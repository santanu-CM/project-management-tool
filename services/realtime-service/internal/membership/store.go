package membership

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// allowedUsersSQL mirrors the API's project visibility rule
// (apps/api projects module): within an org, active admins and managers see
// every live project; members and clients need a project_members row.
// Disabled org memberships, deleted users, and deleted or foreign-org
// projects yield no rows. Read-only: realtime-service never writes core tables.
const allowedUsersSQL = `
SELECT om.user_id::text
FROM org_members om
JOIN users u ON u.id = om.user_id AND u.deleted_at IS NULL
WHERE om.org_id = $1::uuid
  AND om.disabled_at IS NULL
  AND EXISTS (
    SELECT 1 FROM projects p
    WHERE p.id = $2::uuid AND p.org_id = $1::uuid AND p.deleted_at IS NULL
  )
  AND (
    om.role::text IN ('admin', 'manager')
    OR EXISTS (
      SELECT 1 FROM project_members pm
      WHERE pm.project_id = $2::uuid AND pm.org_id = $1::uuid AND pm.user_id = om.user_id
    )
  )`

// Connect opens a small read-only pool. Queries use the simple exec mode (no
// server-side prepared statements) so the service also works behind PgBouncer
// transaction pooling.
func Connect(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, fmt.Errorf("parse DATABASE_URL: %w", err)
	}
	cfg.MaxConns = 4
	cfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec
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

// PostgresLookup returns a Lookup backed by pool.
func PostgresLookup(pool *pgxpool.Pool) Lookup {
	return func(ctx context.Context, orgID, projectID string) ([]string, error) {
		if !looksLikeUUID(orgID) || !looksLikeUUID(projectID) {
			// Not ids the API could have issued: nobody is allowed. Avoids a
			// Postgres cast error being treated as an outage.
			return nil, nil
		}
		rows, err := pool.Query(ctx, allowedUsersSQL, orgID, projectID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var ids []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return nil, err
			}
			ids = append(ids, id)
		}
		return ids, rows.Err()
	}
}

func looksLikeUUID(value string) bool {
	if len(value) != 36 {
		return false
	}
	for i, r := range value {
		switch i {
		case 8, 13, 18, 23:
			if r != '-' {
				return false
			}
		default:
			isHex := (r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')
			if !isHex {
				return false
			}
		}
	}
	return true
}
