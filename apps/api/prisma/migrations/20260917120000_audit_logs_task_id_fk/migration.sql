-- task_id stays nullable for support_access.org_viewed. Soft-delete does not
-- remove the tasks row, so the FK is safe. SET NULL keeps history if a
-- hypothetical future hard-delete ever lands.
ALTER TABLE "audit_logs"
  ADD CONSTRAINT "audit_logs_task_id_fkey"
  FOREIGN KEY ("task_id") REFERENCES "tasks"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
