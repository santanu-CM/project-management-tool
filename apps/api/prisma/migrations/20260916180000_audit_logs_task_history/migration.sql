-- Task history reuses audit_logs. task_id is not an FK so soft-delete
-- does not wipe the compliance row; GET history still 404s with the task.
ALTER TABLE "audit_logs" ADD COLUMN "task_id" UUID;
ALTER TABLE "audit_logs" ADD COLUMN "metadata" JSONB NOT NULL DEFAULT '{}';

CREATE INDEX "audit_logs_org_id_task_id_created_at_idx"
  ON "audit_logs"("org_id", "task_id", "created_at" DESC);
