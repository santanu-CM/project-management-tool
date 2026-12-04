-- Part 1: rename Kanban columns task_lists → stages, tasks.task_list_id → stage_id
ALTER TABLE "task_lists" RENAME TO "stages";

ALTER TABLE "stages" RENAME CONSTRAINT "task_lists_pkey" TO "stages_pkey";
ALTER TABLE "stages" RENAME CONSTRAINT "task_lists_org_id_fkey" TO "stages_org_id_fkey";
ALTER TABLE "stages" RENAME CONSTRAINT "task_lists_project_id_org_id_fkey" TO "stages_project_id_org_id_fkey";

ALTER INDEX "task_lists_org_id_project_id_position_idx" RENAME TO "stages_org_id_project_id_position_idx";
ALTER INDEX "task_lists_id_org_id_key" RENAME TO "stages_id_org_id_key";

ALTER TABLE "tasks" DROP CONSTRAINT "tasks_task_list_id_org_id_fkey";
DROP INDEX "tasks_org_id_project_id_task_list_id_position_idx";

ALTER TABLE "tasks" RENAME COLUMN "task_list_id" TO "stage_id";

ALTER TABLE "tasks" ADD CONSTRAINT "tasks_stage_id_org_id_fkey"
  FOREIGN KEY ("stage_id", "org_id") REFERENCES "stages"("id", "org_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Part 2: real Task List containers + backfill
CREATE TABLE "task_lists" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "task_lists_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "task_lists_id_org_id_key" ON "task_lists"("id", "org_id");
CREATE INDEX "task_lists_org_id_project_id_position_idx" ON "task_lists"("org_id", "project_id", "position");

ALTER TABLE "task_lists" ADD CONSTRAINT "task_lists_org_id_fkey"
  FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_lists" ADD CONSTRAINT "task_lists_project_id_org_id_fkey"
  FOREIGN KEY ("project_id", "org_id") REFERENCES "projects"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Default "General" list per project (including soft-deleted projects that still hold tasks)
INSERT INTO "task_lists" ("id", "org_id", "project_id", "name", "position", "created_at", "updated_at")
SELECT gen_random_uuid(), p."org_id", p."id", 'General', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "projects" p;

ALTER TABLE "tasks" ADD COLUMN "task_list_id" UUID;

UPDATE "tasks" t
SET "task_list_id" = tl."id"
FROM "task_lists" tl
WHERE tl."project_id" = t."project_id" AND tl."org_id" = t."org_id" AND tl."name" = 'General' AND tl."position" = 0;

ALTER TABLE "tasks" ALTER COLUMN "task_list_id" SET NOT NULL;

ALTER TABLE "tasks" ADD CONSTRAINT "tasks_task_list_id_org_id_fkey"
  FOREIGN KEY ("task_list_id", "org_id") REFERENCES "task_lists"("id", "org_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "tasks_org_id_project_id_task_list_id_stage_id_position_idx"
  ON "tasks"("org_id", "project_id", "task_list_id", "stage_id", "position");
