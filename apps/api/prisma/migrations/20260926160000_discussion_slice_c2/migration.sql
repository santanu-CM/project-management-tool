-- Discussion Slice C2: subscribers + discussion_message notification type.

CREATE TYPE "NotificationType_new" AS ENUM (
  'task_assigned',
  'comment_added',
  'due_date',
  'mention',
  'discussion_message'
);

ALTER TABLE "notifications"
  ALTER COLUMN "type" TYPE "NotificationType_new"
  USING ("type"::text::"NotificationType_new");

DROP TYPE "NotificationType";
ALTER TYPE "NotificationType_new" RENAME TO "NotificationType";

CREATE TABLE "discussion_subscribers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "discussion_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discussion_subscribers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "discussion_subscribers_id_org_id_key" ON "discussion_subscribers"("id", "org_id");
CREATE UNIQUE INDEX "discussion_subscribers_discussion_id_user_id_key" ON "discussion_subscribers"("discussion_id", "user_id");
CREATE INDEX "discussion_subscribers_org_id_discussion_id_idx" ON "discussion_subscribers"("org_id", "discussion_id");
CREATE INDEX "discussion_subscribers_org_id_user_id_idx" ON "discussion_subscribers"("org_id", "user_id");

ALTER TABLE "discussion_subscribers" ADD CONSTRAINT "discussion_subscribers_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discussion_subscribers" ADD CONSTRAINT "discussion_subscribers_discussion_id_org_id_fkey" FOREIGN KEY ("discussion_id", "org_id") REFERENCES "discussions"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discussion_subscribers" ADD CONSTRAINT "discussion_subscribers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
