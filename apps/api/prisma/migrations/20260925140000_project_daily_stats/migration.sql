-- Forward-looking burnup snapshots (Overview Summary). No historical backfill.
CREATE TABLE "project_daily_stats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "stat_date" DATE NOT NULL,
    "total_tasks" INTEGER NOT NULL,
    "completed_tasks" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "project_daily_stats_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "project_daily_stats_project_id_stat_date_key"
  ON "project_daily_stats"("project_id", "stat_date");
CREATE INDEX "project_daily_stats_org_id_project_id_stat_date_idx"
  ON "project_daily_stats"("org_id", "project_id", "stat_date");

ALTER TABLE "project_daily_stats"
  ADD CONSTRAINT "project_daily_stats_org_id_fkey"
  FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "project_daily_stats"
  ADD CONSTRAINT "project_daily_stats_project_id_org_id_fkey"
  FOREIGN KEY ("project_id", "org_id") REFERENCES "projects"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;
