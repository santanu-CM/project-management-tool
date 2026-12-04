-- Discussion Slice G: proof versions + discussion_proof_annotations.

ALTER TABLE "discussion_message_attachments"
    ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "approval_status" "ProofApprovalStatus" NOT NULL DEFAULT 'pending',
    ADD COLUMN "proof_root_id" UUID,
    ADD COLUMN "annotation_seq" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "approval_decided_by_user_id" UUID,
    ADD COLUMN "approval_decided_at" TIMESTAMPTZ(6);

ALTER TABLE "discussion_message_attachments"
    ADD CONSTRAINT "discussion_message_attachments_approval_decided_check" CHECK (
        ("approval_status" = 'pending' AND "approval_decided_by_user_id" IS NULL AND "approval_decided_at" IS NULL)
        OR ("approval_status" IN ('approved', 'rejected') AND "approval_decided_by_user_id" IS NOT NULL AND "approval_decided_at" IS NOT NULL)
    );

ALTER TABLE "discussion_message_attachments"
    ADD CONSTRAINT "discussion_message_attachments_id_org_id_project_id_discussion_id_key"
    UNIQUE ("id", "org_id", "project_id", "discussion_id");

ALTER TABLE "discussion_message_attachments"
    ADD CONSTRAINT "discussion_message_attachments_proof_root_id_org_id_project_id_discussion_id_fkey"
    FOREIGN KEY ("proof_root_id", "org_id", "project_id", "discussion_id")
    REFERENCES "discussion_message_attachments"("id", "org_id", "project_id", "discussion_id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussion_message_attachments"
    ADD CONSTRAINT "discussion_message_attachments_approval_decided_by_user_id_fkey"
    FOREIGN KEY ("approval_decided_by_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "discussion_message_attachments_org_id_proof_root_id_version_key"
    ON "discussion_message_attachments"("org_id", "proof_root_id", "version")
    WHERE "proof_root_id" IS NOT NULL;

CREATE INDEX "discussion_message_attachments_org_id_proof_root_id_idx"
    ON "discussion_message_attachments"("org_id", "proof_root_id")
    WHERE "proof_root_id" IS NOT NULL;

CREATE TABLE "discussion_proof_annotations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "discussion_id" UUID NOT NULL,
    "attachment_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "kind" "ProofAnnotationKind" NOT NULL DEFAULT 'pin',
    "page" INTEGER NOT NULL DEFAULT 1,
    "x" DOUBLE PRECISION NOT NULL,
    "y" DOUBLE PRECISION NOT NULL,
    "width" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "height" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "body" TEXT NOT NULL,
    "resolved_at" TIMESTAMPTZ(6),
    "resolved_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "discussion_proof_annotations_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "discussion_proof_annotations"
    ADD CONSTRAINT "discussion_proof_annotations_attachment_id_org_id_project_id_discussion_id_fkey"
    FOREIGN KEY ("attachment_id", "org_id", "project_id", "discussion_id")
    REFERENCES "discussion_message_attachments"("id", "org_id", "project_id", "discussion_id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussion_proof_annotations"
    ADD CONSTRAINT "discussion_proof_annotations_org_id_fkey"
    FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discussion_proof_annotations"
    ADD CONSTRAINT "discussion_proof_annotations_author_id_fkey"
    FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "discussion_proof_annotations"
    ADD CONSTRAINT "discussion_proof_annotations_resolved_by_user_id_fkey"
    FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "discussion_proof_annotations_org_id_attachment_id_number_key"
    ON "discussion_proof_annotations"("org_id", "attachment_id", "number");

CREATE INDEX "discussion_proof_annotations_org_id_discussion_id_idx"
    ON "discussion_proof_annotations"("org_id", "discussion_id");

ALTER TABLE "discussion_proof_annotations" ADD CONSTRAINT "discussion_proof_annotations_geometry_check" CHECK (
    ("kind" = 'pin' AND "width" = 0 AND "height" = 0)
    OR ("kind" = 'rect' AND "width" > 0 AND "height" > 0)
);

ALTER TABLE "discussion_proof_annotations" ADD CONSTRAINT "discussion_proof_annotations_number_check" CHECK ("number" >= 1);

ALTER TABLE "discussion_proof_annotations" ADD CONSTRAINT "discussion_proof_annotations_resolved_check" CHECK (
    ("resolved_at" IS NULL AND "resolved_by_user_id" IS NULL)
    OR ("resolved_at" IS NOT NULL AND "resolved_by_user_id" IS NOT NULL)
);
