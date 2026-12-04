-- Discussion Slice F1: message attachments.
-- An upload is a draft (message_id NULL) owned by its uploader until the
-- message create/edit transaction links it. The composite message FK keeps a
-- file in its message's discussion + org; deleting a message (including a
-- parent's cascaded replies) removes its attachment rows. Storage objects are
-- removed by the API after commit.

CREATE TABLE "discussion_message_attachments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "discussion_id" UUID NOT NULL,
    "message_id" UUID,
    "uploaded_by_user_id" UUID NOT NULL,
    "r2_key" TEXT NOT NULL,
    "original_filename" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "discussion_message_attachments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "discussion_message_attachments_org_id_message_id_idx" ON "discussion_message_attachments"("org_id", "message_id");

CREATE INDEX "discussion_message_attachments_org_id_discussion_id_uploade_idx" ON "discussion_message_attachments"("org_id", "discussion_id", "uploaded_by_user_id");

CREATE UNIQUE INDEX "discussion_message_attachments_id_org_id_key" ON "discussion_message_attachments"("id", "org_id");

ALTER TABLE "discussion_message_attachments" ADD CONSTRAINT "discussion_message_attachments_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussion_message_attachments" ADD CONSTRAINT "discussion_message_attachments_project_id_org_id_fkey" FOREIGN KEY ("project_id", "org_id") REFERENCES "projects"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussion_message_attachments" ADD CONSTRAINT "discussion_message_attachments_discussion_id_org_id_fkey" FOREIGN KEY ("discussion_id", "org_id") REFERENCES "discussions"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussion_message_attachments" ADD CONSTRAINT "discussion_message_attachments_message_id_discussion_id_or_fkey" FOREIGN KEY ("message_id", "discussion_id", "org_id") REFERENCES "discussion_messages"("id", "discussion_id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussion_message_attachments" ADD CONSTRAINT "discussion_message_attachments_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
