-- Project Settings: manager, category, project status, calendar start/end dates.
-- Project status is org-scoped lifecycle (Active/On Hold/Completed), NOT task Stage.

CREATE TABLE "project_categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#185ae8',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "project_categories_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "project_categories_id_org_id_key" ON "project_categories"("id", "org_id");
CREATE UNIQUE INDEX "project_categories_org_id_name_key" ON "project_categories"("org_id", "name");
CREATE INDEX "project_categories_org_id_idx" ON "project_categories"("org_id");

ALTER TABLE "project_categories"
  ADD CONSTRAINT "project_categories_org_id_fkey"
  FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "project_statuses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "project_statuses_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "project_statuses_id_org_id_key" ON "project_statuses"("id", "org_id");
CREATE UNIQUE INDEX "project_statuses_org_id_name_key" ON "project_statuses"("org_id", "name");
CREATE INDEX "project_statuses_org_id_position_idx" ON "project_statuses"("org_id", "position");

ALTER TABLE "project_statuses"
  ADD CONSTRAINT "project_statuses_org_id_fkey"
  FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "projects" ADD COLUMN "manager_user_id" UUID;
ALTER TABLE "projects" ADD COLUMN "category_id" UUID;
ALTER TABLE "projects" ADD COLUMN "status_id" UUID;
ALTER TABLE "projects" ADD COLUMN "start_date" DATE;
ALTER TABLE "projects" ADD COLUMN "end_date" DATE;

CREATE INDEX "projects_org_id_manager_user_id_idx" ON "projects"("org_id", "manager_user_id");
CREATE INDEX "projects_org_id_category_id_idx" ON "projects"("org_id", "category_id");
CREATE INDEX "projects_org_id_status_id_idx" ON "projects"("org_id", "status_id");

ALTER TABLE "projects"
  ADD CONSTRAINT "projects_manager_user_id_fkey"
  FOREIGN KEY ("manager_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "projects"
  ADD CONSTRAINT "projects_category_id_org_id_fkey"
  FOREIGN KEY ("category_id", "org_id") REFERENCES "project_categories"("id", "org_id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "projects"
  ADD CONSTRAINT "projects_status_id_org_id_fkey"
  FOREIGN KEY ("status_id", "org_id") REFERENCES "project_statuses"("id", "org_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seed default project statuses for every existing org.
INSERT INTO "project_statuses" ("id", "org_id", "name", "position", "created_at", "updated_at")
SELECT gen_random_uuid(), o."id", d."name", d."position", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "organizations" o
CROSS JOIN (
  VALUES
    ('Active', 0),
    ('On Hold', 1),
    ('Completed', 2)
) AS d("name", "position");
