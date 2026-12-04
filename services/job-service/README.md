# job-service

Scheduled Go runner. Cron is UTC, every 15 minutes (`*/15 * * * *`).

- `due_date_reminder` - scans incomplete tasks with at least one `task_assignees` row and publishes `due_date_reminder` to `pm.events` when each assignee's calendar day is tomorrow, today, or after `tasks.due_date` (Postgres `DATE`). Unassigned tasks (no join rows) are skipped. Idempotency is `due_date_reminder_sends` `(task_id, due_date, kind, assignee_user_id)`, not `job_runs` alone.
- `file_cleanup` - scheduled no-op. Logs `file_cleanup_skipped` with `reason=retention_not_confirmed`. Does not delete R2 objects.

Go-owned tables (`job_runs`, `due_date_reminder_sends`) are applied at startup from `migrations/`. They are not in Prisma.

## Verify

```powershell
docker compose --profile go up -d --build job-service
```

Metrics: http://localhost:8082/metrics

```powershell
cd services/job-service
go test ./...
```
