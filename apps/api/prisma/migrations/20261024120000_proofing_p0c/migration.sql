-- Proofing P0c: version families and approval decision metadata.

ALTER TABLE "task_attachments"
    ADD COLUMN "proof_root_id" UUID,
    ADD COLUMN "approval_decided_by_user_id" UUID,
    ADD COLUMN "approval_decided_at" TIMESTAMPTZ(6);

ALTER TABLE "task_attachments"
    ADD CONSTRAINT "task_attachments_approval_decided_check" CHECK (
        ("approval_status" = 'pending' AND "approval_decided_by_user_id" IS NULL AND "approval_decided_at" IS NULL)
        OR ("approval_status" IN ('approved', 'rejected') AND "approval_decided_by_user_id" IS NOT NULL AND "approval_decided_at" IS NOT NULL)
    );

ALTER TABLE "task_attachments"
    ADD CONSTRAINT "task_attachments_proof_root_id_org_id_project_id_task_id_fkey"
    FOREIGN KEY ("proof_root_id", "org_id", "project_id", "task_id")
    REFERENCES "task_attachments"("id", "org_id", "project_id", "task_id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "task_attachments"
    ADD CONSTRAINT "task_attachments_approval_decided_by_user_id_fkey"
    FOREIGN KEY ("approval_decided_by_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "task_attachments_org_id_proof_root_id_version_key"
    ON "task_attachments"("org_id", "proof_root_id", "version")
    WHERE "proof_root_id" IS NOT NULL;

CREATE INDEX "task_attachments_org_id_proof_root_id_idx"
    ON "task_attachments"("org_id", "proof_root_id")
    WHERE "proof_root_id" IS NOT NULL;
