-- Proofing P0a: image annotations (pin + rect), stable numbers, resolve state.
-- project_id / task_id are pinned to the linked attachment by a composite FK
-- onto task_attachments(id, org_id, project_id, task_id), so they cannot drift
-- from the attachment. Coordinates are fractions (0-1) of the image (or page).

CREATE TYPE "ProofAnnotationKind" AS ENUM ('pin', 'rect');

ALTER TABLE "proof_annotations"
    ADD COLUMN "project_id" UUID,
    ADD COLUMN "task_id" UUID,
    ADD COLUMN "number" INTEGER,
    ADD COLUMN "kind" "ProofAnnotationKind" NOT NULL DEFAULT 'pin',
    ADD COLUMN "resolved_at" TIMESTAMPTZ(6),
    ADD COLUMN "resolved_by_user_id" UUID;

-- Backfill existing rows (seed data only) from their attachment.
UPDATE "proof_annotations" AS pa
SET "project_id" = ta."project_id", "task_id" = ta."task_id"
FROM "task_attachments" AS ta
WHERE ta."id" = pa."attachment_id" AND ta."org_id" = pa."org_id";

UPDATE "proof_annotations" SET "kind" = 'rect' WHERE "width" > 0 AND "height" > 0;
UPDATE "proof_annotations" SET "width" = 0, "height" = 0 WHERE "kind" = 'pin';

WITH numbered AS (
    SELECT "id", ROW_NUMBER() OVER (PARTITION BY "org_id", "attachment_id" ORDER BY "created_at", "id") AS n
    FROM "proof_annotations"
)
UPDATE "proof_annotations" AS pa SET "number" = numbered.n
FROM numbered WHERE numbered."id" = pa."id";

ALTER TABLE "proof_annotations"
    ALTER COLUMN "project_id" SET NOT NULL,
    ALTER COLUMN "task_id" SET NOT NULL,
    ALTER COLUMN "number" SET NOT NULL;

ALTER TABLE "proof_annotations" DROP CONSTRAINT "proof_annotations_attachment_id_org_id_fkey";
DROP INDEX "proof_annotations_org_id_attachment_id_idx";

CREATE UNIQUE INDEX "task_attachments_id_org_id_project_id_task_id_key" ON "task_attachments"("id", "org_id", "project_id", "task_id");

CREATE UNIQUE INDEX "proof_annotations_org_id_attachment_id_number_key" ON "proof_annotations"("org_id", "attachment_id", "number");

CREATE INDEX "proof_annotations_org_id_task_id_idx" ON "proof_annotations"("org_id", "task_id");

ALTER TABLE "proof_annotations" ADD CONSTRAINT "proof_annotations_attachment_id_org_id_project_id_task_id_fkey" FOREIGN KEY ("attachment_id", "org_id", "project_id", "task_id") REFERENCES "task_attachments"("id", "org_id", "project_id", "task_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "proof_annotations" ADD CONSTRAINT "proof_annotations_resolved_by_user_id_fkey" FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Geometry: values rounded to 6 decimals by the API; 1e-6 slack absorbs float sums.
ALTER TABLE "proof_annotations" ADD CONSTRAINT "proof_annotations_geometry_check" CHECK (
    "page" >= 1
    AND "x" >= 0 AND "x" <= 1
    AND "y" >= 0 AND "y" <= 1
    AND "width" >= 0 AND "height" >= 0
    AND "x" + "width" <= 1.000001
    AND "y" + "height" <= 1.000001
    AND (
        ("kind" = 'pin' AND "width" = 0 AND "height" = 0)
        OR ("kind" = 'rect' AND "width" > 0 AND "height" > 0)
    )
);

ALTER TABLE "proof_annotations" ADD CONSTRAINT "proof_annotations_number_check" CHECK ("number" >= 1);

ALTER TABLE "proof_annotations" ADD CONSTRAINT "proof_annotations_resolved_check" CHECK (
    ("resolved_at" IS NULL) = ("resolved_by_user_id" IS NULL)
);
