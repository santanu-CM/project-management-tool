-- Discussion Slice B: categories + title/lifecycle fields; drop auto-updatedAt.

CREATE TABLE "discussion_categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#185ae8',
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "discussion_categories_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "discussion_categories_id_org_id_key" ON "discussion_categories"("id", "org_id");
CREATE UNIQUE INDEX "discussion_categories_project_id_name_key" ON "discussion_categories"("project_id", "name");
CREATE INDEX "discussion_categories_org_id_project_id_position_idx" ON "discussion_categories"("org_id", "project_id", "position");

ALTER TABLE "discussion_categories" ADD CONSTRAINT "discussion_categories_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discussion_categories" ADD CONSTRAINT "discussion_categories_project_id_org_id_fkey" FOREIGN KEY ("project_id", "org_id") REFERENCES "projects"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussions" ADD COLUMN "category_id" UUID;
ALTER TABLE "discussions" ADD COLUMN "archived_at" TIMESTAMPTZ(6);
ALTER TABLE "discussions" ADD COLUMN "deleted_at" TIMESTAMPTZ(6);

ALTER TABLE "discussions" ADD CONSTRAINT "discussions_category_id_org_id_fkey" FOREIGN KEY ("category_id", "org_id") REFERENCES "discussion_categories"("id", "org_id") ON DELETE SET NULL ON UPDATE CASCADE;

DROP INDEX IF EXISTS "discussions_org_id_project_id_updated_at_idx";
CREATE INDEX "discussions_org_id_project_id_deleted_at_archived_at_updated_at_idx" ON "discussions"("org_id", "project_id", "deleted_at", "archived_at", "updated_at");
CREATE INDEX "discussions_org_id_category_id_idx" ON "discussions"("org_id", "category_id");
