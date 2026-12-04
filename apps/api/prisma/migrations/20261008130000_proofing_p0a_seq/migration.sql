-- P0a: per-file annotation counter so a deleted highest number is never reissued.
ALTER TABLE "task_attachments" ADD COLUMN "annotation_seq" INTEGER NOT NULL DEFAULT 0;

UPDATE "task_attachments" AS ta
SET "annotation_seq" = sub.max_number
FROM (
  SELECT "attachment_id", "org_id", MAX("number") AS max_number
  FROM "proof_annotations"
  GROUP BY "attachment_id", "org_id"
) AS sub
WHERE ta."id" = sub."attachment_id" AND ta."org_id" = sub."org_id";

ALTER TABLE "task_attachments"
  ADD CONSTRAINT "task_attachments_annotation_seq_check" CHECK ("annotation_seq" >= 0);
