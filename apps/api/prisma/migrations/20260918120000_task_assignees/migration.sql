-- Multi-assignee: join table replaces tasks.assignee_user_id (no primary assignee).

CREATE TABLE "task_assignees" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "assigned_by_user_id" UUID,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_assignees_pkey" PRIMARY KEY ("id")
);

-- Backfill existing single assignees (including soft-deleted tasks) so restore stays consistent.
INSERT INTO "task_assignees" ("id", "org_id", "task_id", "user_id", "assigned_by_user_id", "assigned_at")
SELECT gen_random_uuid(),
       t."org_id",
       t."id",
       t."assignee_user_id",
       NULL,
       COALESCE(t."updated_at", t."created_at")
FROM "tasks" t
WHERE t."assignee_user_id" IS NOT NULL;

CREATE UNIQUE INDEX "task_assignees_task_id_user_id_key" ON "task_assignees"("task_id", "user_id");
CREATE INDEX "task_assignees_org_id_user_id_idx" ON "task_assignees"("org_id", "user_id");
CREATE INDEX "task_assignees_org_id_task_id_idx" ON "task_assignees"("org_id", "task_id");

ALTER TABLE "task_assignees"
  ADD CONSTRAINT "task_assignees_org_id_fkey"
  FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "task_assignees"
  ADD CONSTRAINT "task_assignees_task_id_org_id_fkey"
  FOREIGN KEY ("task_id", "org_id") REFERENCES "tasks"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "task_assignees"
  ADD CONSTRAINT "task_assignees_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "task_assignees"
  ADD CONSTRAINT "task_assignees_assigned_by_user_id_fkey"
  FOREIGN KEY ("assigned_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Drop single-assignee column.
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_assignee_user_id_fkey";
DROP INDEX IF EXISTS "tasks_org_id_assignee_user_id_idx";
ALTER TABLE "tasks" DROP COLUMN "assignee_user_id";
