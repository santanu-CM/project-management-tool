-- Multi-assignee due-date reminders: one send row per assignee.

ALTER TABLE due_date_reminder_sends
  ADD COLUMN IF NOT EXISTS assignee_user_id UUID;

-- Existing rows (pre-multi-assignee) keep a sentinel so the new unique key works.
UPDATE due_date_reminder_sends
SET assignee_user_id = '00000000-0000-0000-0000-000000000000'
WHERE assignee_user_id IS NULL;

ALTER TABLE due_date_reminder_sends
  ALTER COLUMN assignee_user_id SET NOT NULL;

ALTER TABLE due_date_reminder_sends
  DROP CONSTRAINT IF EXISTS due_date_reminder_sends_task_id_due_date_kind_key;

ALTER TABLE due_date_reminder_sends
  ADD CONSTRAINT due_date_reminder_sends_task_due_kind_assignee_key
  UNIQUE (task_id, due_date, kind, assignee_user_id);
