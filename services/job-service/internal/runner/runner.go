package runner

import (
	"context"
	"log/slog"
	"time"

	"github.com/codersmind/job-service/internal/jobs/cleanup"
	"github.com/codersmind/job-service/internal/jobs/duedate"
	"github.com/codersmind/job-service/internal/jobs/projectstats"
	"github.com/codersmind/job-service/internal/metrics"
	"github.com/codersmind/job-service/internal/store"
)

type Runner struct {
	Store    store.Store
	Pub      duedate.Publisher
	Metrics  *metrics.Counters
	StaleAfter time.Duration
	Now      func() time.Time
}

func (r Runner) now() time.Time {
	if r.Now != nil {
		return r.Now().UTC()
	}
	return time.Now().UTC()
}

func (r Runner) DueDateReminders(ctx context.Context) {
	r.withRun(ctx, "due_date_reminder", func(ctx context.Context) error {
		cands, err := r.Store.ListDueCandidates(ctx, r.now())
		if err != nil {
			return err
		}
		res, err := duedate.Process(ctx, r.now(), cands, r.Store, r.Pub)
		if err != nil {
			return err
		}
		r.Metrics.Published.Add(int64(res.Published))
		r.Metrics.SkippedLedger.Add(int64(res.Skipped))
		slog.Info("due_date_reminder_done", "candidates", len(cands), "published", res.Published, "skipped", res.Skipped)
		return nil
	})
}

func (r Runner) FileCleanup(ctx context.Context) {
	r.withRun(ctx, "file_cleanup", func(ctx context.Context) error {
		cleanup.Run(ctx, r.Metrics)
		return nil
	})
}

func (r Runner) ProjectDailyStats(ctx context.Context) {
	r.withRun(ctx, "project_daily_stats", func(ctx context.Context) error {
		n, err := projectstats.Run(ctx, r.now(), r.Store)
		if err != nil {
			return err
		}
		slog.Info("project_daily_stats_done", "rows", n)
		return nil
	})
}

func (r Runner) withRun(ctx context.Context, jobName string, fn func(context.Context) error) {
	if _, err := r.Store.ReclaimStale(ctx, jobName, r.StaleAfter); err != nil {
		slog.Error("job_reclaim_failed", "job", jobName, "err", err.Error())
		return
	}
	id, started, err := r.Store.TryStartRun(ctx, jobName)
	if err != nil {
		slog.Error("job_start_failed", "job", jobName, "err", err.Error())
		r.Metrics.RunsFailed.Add(1)
		return
	}
	if !started {
		slog.Info("job_already_running", "job", jobName)
		return
	}
	r.Metrics.Runs.Add(1)
	if err := fn(ctx); err != nil {
		r.Metrics.RunsFailed.Add(1)
		slog.Error("job_failed", "job", jobName, "err", err.Error())
		_ = r.Store.FinishRun(ctx, id, "failed", err.Error())
		return
	}
	if err := r.Store.FinishRun(ctx, id, "succeeded", ""); err != nil {
		slog.Error("job_finish_failed", "job", jobName, "err", err.Error())
	}
}
