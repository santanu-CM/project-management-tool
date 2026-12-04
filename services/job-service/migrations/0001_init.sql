CREATE TABLE IF NOT EXISTS job_service_migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS job_runs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_name     TEXT NOT NULL,
  started_at   TIMESTAMPTZ NOT NULL,
  finished_at  TIMESTAMPTZ,
  status       TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS job_runs_one_running
  ON job_runs (job_name)
  WHERE status = 'running';

CREATE INDEX IF NOT EXISTS job_runs_name_started_idx
  ON job_runs (job_name, started_at DESC);

CREATE TABLE IF NOT EXISTS due_date_reminder_sends (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       UUID NOT NULL,
  task_id      UUID NOT NULL,
  due_date     DATE NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('due_tomorrow', 'due_today', 'overdue')),
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (task_id, due_date, kind)
);

CREATE INDEX IF NOT EXISTS due_date_reminder_sends_org_idx
  ON due_date_reminder_sends (org_id, published_at DESC);
