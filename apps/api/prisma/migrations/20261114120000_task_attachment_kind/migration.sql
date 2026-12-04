-- Task attachments: record what an upload is FOR instead of inferring it from
-- "comment_id IS NULL".
--
-- Before: the Files section (and proofing) showed every row with no comment
-- link. A comment upload that was never linked (abandoned draft, a client
-- calling the API without `purpose`, or a row left behind when its comment was
-- deleted — the FK is ON DELETE SET NULL) therefore appeared as a task File.
-- Clients are not allowed to add task Files, so that was a permission bypass.
--
-- After: `kind` is set once at upload and never changes.
--   file    = Task Files section upload, or a proof version of one
--   comment = uploaded for a comment (a draft until linked; hidden from Files)

CREATE TYPE "TaskAttachmentKind" AS ENUM ('file', 'comment');

ALTER TABLE "task_attachments" ADD COLUMN "kind" "TaskAttachmentKind";

-- 1. Linked to a comment: a comment upload.
UPDATE "task_attachments" SET "kind" = 'comment' WHERE "comment_id" IS NOT NULL;

-- 2. Unlinked rows uploaded by someone who is a client in that org cannot be
--    legitimate Files uploads (clients are barred from the Files section) —
--    unless the row has since been used as a proof (it has versions,
--    annotations or an approval decision), in which case it stays a file so no
--    proofing work disappears.
UPDATE "task_attachments" a
SET "kind" = 'comment'
WHERE a."kind" IS NULL
  AND a."comment_id" IS NULL
  AND a."proof_root_id" IS NULL
  AND a."approval_status" = 'pending'
  AND NOT EXISTS (SELECT 1 FROM "task_attachments" v WHERE v."proof_root_id" = a."id")
  AND NOT EXISTS (SELECT 1 FROM "proof_annotations" n WHERE n."attachment_id" = a."id")
  AND EXISTS (
    SELECT 1 FROM "org_members" om
    WHERE om."org_id" = a."org_id"
      AND om."user_id" = a."uploaded_by_user_id"
      AND om."role" = 'client'
  );

-- 3. Everything else that is unlinked keeps its current behaviour: it is shown
--    in Files today, so it stays a file. (Abandoned drafts from members cannot
--    be told apart from real Files uploads after the fact.)
UPDATE "task_attachments" SET "kind" = 'file' WHERE "kind" IS NULL;

ALTER TABLE "task_attachments" ALTER COLUMN "kind" SET NOT NULL;

-- Default 'file' reproduces the pre-migration behaviour for any API instance
-- still running the previous release while this migration is applied
-- (expand/contract). Current code always sets `kind` explicitly.
ALTER TABLE "task_attachments" ALTER COLUMN "kind" SET DEFAULT 'file';

-- Hard guards (SQL only — keep them if `prisma migrate dev` ever proposes a drop):
-- a Files row is never attached to a comment ...
ALTER TABLE "task_attachments"
  ADD CONSTRAINT "task_attachments_file_not_on_comment"
  CHECK ("kind" = 'comment' OR "comment_id" IS NULL);

-- ... and a proof version always belongs to the Files section.
ALTER TABLE "task_attachments"
  ADD CONSTRAINT "task_attachments_proof_version_is_file"
  CHECK ("proof_root_id" IS NULL OR "kind" = 'file');

-- Files-section list: WHERE org_id = ? AND task_id = ? AND kind = 'file'.
CREATE INDEX "task_attachments_org_id_task_id_kind_idx"
  ON "task_attachments" ("org_id", "task_id", "kind");
