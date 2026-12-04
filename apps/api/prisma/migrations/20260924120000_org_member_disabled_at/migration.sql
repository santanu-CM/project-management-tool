-- Org-scoped member deactivation (Section 3d follow-up).
-- Nullable timestamptz: NULL = active, set = deactivated in this org only.
ALTER TABLE "org_members" ADD COLUMN "disabled_at" TIMESTAMPTZ(6);
