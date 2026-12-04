package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/codersmind/job-service/internal/jobs/duedate"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Store struct {
	Pool *pgxpool.Pool
}

func (s Store) ReclaimStale(ctx context.Context, jobName string, olderThan time.Duration) (int64, error) {
	tag, err := s.Pool.Exec(ctx, `
		UPDATE job_runs
		SET status = 'failed',
		    error = 'stale_running',
		    finished_at = now(),
		    updated_at = now()
		WHERE job_name = $1
		  AND status = 'running'
		  AND started_at < now() - make_interval(secs => $2)
	`, jobName, int(olderThan.Seconds()))
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (s Store) TryStartRun(ctx context.Context, jobName string) (id string, started bool, err error) {
	err = s.Pool.QueryRow(ctx, `
		INSERT INTO job_runs (job_name, started_at, status)
		VALUES ($1, now(), 'running')
		RETURNING id::text
	`, jobName).Scan(&id)
	if err == nil {
		return id, true, nil
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return "", false, nil
	}
	return "", false, err
}

func (s Store) FinishRun(ctx context.Context, id, status, errMsg string) error {
	_, err := s.Pool.Exec(ctx, `
		UPDATE job_runs
		SET status = $2,
		    error = NULLIF($3, ''),
		    finished_at = now(),
		    updated_at = now()
		WHERE id = $1::uuid
	`, id, status, errMsg)
	return err
}

func (s Store) TryRecord(ctx context.Context, key duedate.SendKey) (bool, error) {
	tag, err := s.Pool.Exec(ctx, `
		INSERT INTO due_date_reminder_sends (org_id, task_id, due_date, kind, assignee_user_id)
		VALUES ($1::uuid, $2::uuid, $3::date, $4, $5::uuid)
		ON CONFLICT (task_id, due_date, kind, assignee_user_id) DO NOTHING
	`, key.OrgID, key.TaskID, key.DueDate.Format("2006-01-02"), string(key.Kind), key.AssigneeUserID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func (s Store) ListDueCandidates(ctx context.Context, nowUTC time.Time) ([]duedate.Candidate, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT t.id::text,
		       t.org_id::text,
		       t.project_id::text,
		       t.title,
		       p.name,
		       ta.user_id::text,
		       u.email,
		       u.timezone,
		       t.due_date
		FROM tasks t
		JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
		JOIN task_assignees ta ON ta.task_id = t.id AND ta.org_id = t.org_id
		JOIN users u ON u.id = ta.user_id
		WHERE t.deleted_at IS NULL
		  AND t.completed_at IS NULL
		  AND t.due_date IS NOT NULL
		  AND t.due_date <= (($1 AT TIME ZONE COALESCE(NULLIF(u.timezone, ''), 'UTC'))::date + INTERVAL '1 day')
	`, nowUTC.UTC())
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []duedate.Candidate
	for rows.Next() {
		var c duedate.Candidate
		if err := rows.Scan(
			&c.TaskID,
			&c.OrgID,
			&c.ProjectID,
			&c.Title,
			&c.ProjectName,
			&c.AssigneeUserID,
			&c.Email,
			&c.Timezone,
			&c.DueDate,
		); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// UpsertAllProjectDailyStats writes one burnup snapshot per live project for statDate (UTC calendar day).
func (s Store) UpsertAllProjectDailyStats(ctx context.Context, statDate time.Time) (int64, error) {
	tag, err := s.Pool.Exec(ctx, `
		INSERT INTO project_daily_stats (
			org_id, project_id, stat_date, total_tasks, completed_tasks, updated_at
		)
		SELECT
			p.org_id,
			p.id,
			$1::date,
			COALESCE(counts.total_tasks, 0),
			COALESCE(counts.completed_tasks, 0),
			now()
		FROM projects p
		LEFT JOIN LATERAL (
			SELECT
				COUNT(*) FILTER (WHERE t.deleted_at IS NULL)::int AS total_tasks,
				COUNT(*) FILTER (
					WHERE t.deleted_at IS NULL
					  AND (
						t.completed_at IS NOT NULL
						OR EXISTS (
							SELECT 1 FROM stages s
							WHERE s.id = t.stage_id
							  AND s.org_id = t.org_id
							  AND s.is_done_column = true
						)
					  )
				)::int AS completed_tasks
			FROM tasks t
			WHERE t.project_id = p.id
			  AND t.org_id = p.org_id
		) counts ON true
		WHERE p.deleted_at IS NULL
		ON CONFLICT (project_id, stat_date) DO UPDATE SET
			total_tasks = EXCLUDED.total_tasks,
			completed_tasks = EXCLUDED.completed_tasks,
			updated_at = now()
	`, statDate.UTC().Format("2006-01-02"))
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func Connect(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, fmt.Errorf("parse DATABASE_URL: %w", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return pool, nil
}

func IsNoRows(err error) bool {
	return errors.Is(err, pgx.ErrNoRows)
}
