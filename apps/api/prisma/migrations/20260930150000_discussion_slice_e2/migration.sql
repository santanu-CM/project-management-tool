-- Discussion Slice E2: message reactions.
-- Stable keys (not Unicode). One row per (message, user, type).
-- A reaction lives in its message's discussion + org; deleting a message
-- (including a parent's cascaded replies) removes its reactions.

CREATE TYPE "DiscussionReactionType" AS ENUM ('thumbs_up', 'heart', 'laugh', 'celebrate', 'eyes', 'check');

CREATE TABLE "discussion_message_reactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "discussion_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" "DiscussionReactionType" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "discussion_message_reactions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "discussion_message_reactions_org_id_message_id_idx" ON "discussion_message_reactions"("org_id", "message_id");

CREATE INDEX "discussion_message_reactions_org_id_user_id_idx" ON "discussion_message_reactions"("org_id", "user_id");

CREATE UNIQUE INDEX "discussion_message_reactions_message_id_user_id_type_key" ON "discussion_message_reactions"("message_id", "user_id", "type");

ALTER TABLE "discussion_message_reactions" ADD CONSTRAINT "discussion_message_reactions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussion_message_reactions" ADD CONSTRAINT "discussion_message_reactions_message_id_discussion_id_org__fkey" FOREIGN KEY ("message_id", "discussion_id", "org_id") REFERENCES "discussion_messages"("id", "discussion_id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussion_message_reactions" ADD CONSTRAINT "discussion_message_reactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
