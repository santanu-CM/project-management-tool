-- Discussion Slice E1: one-level threads.
-- A reply's parent is a top-level message in the same discussion + org.
-- Deleting a parent cascades to its replies. Existing rows stay top-level (NULL).

ALTER TABLE "discussion_messages" ADD COLUMN "parent_message_id" UUID;

CREATE UNIQUE INDEX "discussion_messages_id_discussion_id_org_id_key" ON "discussion_messages"("id", "discussion_id", "org_id");

CREATE INDEX "discussion_messages_org_id_discussion_id_parent_message_id__idx" ON "discussion_messages"("org_id", "discussion_id", "parent_message_id", "created_at");

ALTER TABLE "discussion_messages" ADD CONSTRAINT "discussion_messages_parent_message_id_discussion_id_org_id_fkey" FOREIGN KEY ("parent_message_id", "discussion_id", "org_id") REFERENCES "discussion_messages"("id", "discussion_id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;
