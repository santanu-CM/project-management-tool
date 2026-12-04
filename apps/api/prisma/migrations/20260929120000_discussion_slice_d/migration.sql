-- Discussion Slice D: private visibility + explicit participants.
-- Existing topics stay public. Participant rows are ignored while public.

CREATE TYPE "DiscussionVisibility" AS ENUM ('public', 'private');

ALTER TABLE "discussions"
  ADD COLUMN "visibility" "DiscussionVisibility" NOT NULL DEFAULT 'public';

CREATE TABLE "discussion_participants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "discussion_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discussion_participants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "discussion_participants_id_org_id_key" ON "discussion_participants"("id", "org_id");
CREATE UNIQUE INDEX "discussion_participants_discussion_id_user_id_key" ON "discussion_participants"("discussion_id", "user_id");
CREATE INDEX "discussion_participants_org_id_discussion_id_idx" ON "discussion_participants"("org_id", "discussion_id");
CREATE INDEX "discussion_participants_org_id_user_id_idx" ON "discussion_participants"("org_id", "user_id");

ALTER TABLE "discussion_participants" ADD CONSTRAINT "discussion_participants_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discussion_participants" ADD CONSTRAINT "discussion_participants_discussion_id_org_id_fkey" FOREIGN KEY ("discussion_id", "org_id") REFERENCES "discussions"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discussion_participants" ADD CONSTRAINT "discussion_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
