-- Recreate generated search_vector so HTML tags in description are not indexed.
DROP INDEX IF EXISTS "tasks_search_vector_idx";
ALTER TABLE "tasks" DROP COLUMN "search_vector";
ALTER TABLE "tasks"
  ADD COLUMN "search_vector" tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce("title", '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(regexp_replace("description", '<[^>]+>', ' ', 'g'), '')), 'B')
  ) STORED;
CREATE INDEX "tasks_search_vector_idx" ON "tasks" USING GIN ("search_vector");

-- Link optional comment-scoped files without a second upload pipeline.
ALTER TABLE "task_attachments"
  ADD COLUMN "comment_id" UUID;

ALTER TABLE "task_attachments"
  ADD CONSTRAINT "task_attachments_comment_id_fkey"
  FOREIGN KEY ("comment_id") REFERENCES "task_comments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "task_attachments_org_id_comment_id_idx" ON "task_attachments" ("org_id", "comment_id");
