-- Slice A: Discussion core — creator attribution + list/message pagination indexes.

ALTER TABLE "discussions" ADD COLUMN "created_by_user_id" UUID;

CREATE INDEX "discussions_org_id_project_id_updated_at_idx" ON "discussions"("org_id", "project_id", "updated_at");

ALTER TABLE "discussions" ADD CONSTRAINT "discussions_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "discussion_messages_id_org_id_key" ON "discussion_messages"("id", "org_id");
