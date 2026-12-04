# realtime-service

SSE server for org-scoped live events.

## Security

- Explicit allow-list: `task_assigned`, `task_updated`, `comment_added`, `due_date_reminder`, `discussion_message_added`, `discussion_notify`, `proof_annotation_changed`, `proof_file_uploaded`, `discussion_proof_annotation_changed`, `discussion_proof_file_uploaded` (see `internal/policy/policy.go`).
- `NEVER_BROADCAST_TO_REALTIME` is loaded from `packages/event-contract/never-broadcast.json` (today: `password_reset_requested`, `invite_created`). The process exits on startup if the allow-list overlaps that file.
- Tenants: after filtering, events go to Redis pub/sub `pm.realtime.org.{orgId}`.
  A connection only subscribes to the `orgId` on its SSE ticket. Personal events
  (`task_assigned`, `due_date_reminder`) are delivered only to the connection
  whose ticket `sub` matches `payload.assigneeUserId`.
- Projects: every non-personal event is **project-scoped**. It is delivered only
  to connections whose user may see `payload.projectId`, using the same rule as
  the API: active org admins and managers see every live project in the org;
  members and clients need a `project_members` row; disabled org members and
  deleted users or projects get nothing. The service reads this from Postgres
  (read-only, `DATABASE_URL`) and caches the allowed-user set per project for
  `REALTIME_MEMBERSHIP_TTL` (default `30s`, 1s–5m). A member removed from a
  project stops receiving its events within that window.
- Fail closed: an event with no `projectId`, or whose membership lookup fails, is
  delivered to nobody and counted in
  `realtime_events_dropped_project_scope_total` (log `event_dropped`). Clients
  recover by refetching; a leak could not be undone.
- Project-scoped events still carry ids only (no titles or other content).
- `JWT_SECRET` has no code default and must match the API. With
  `APP_ENV=production` the placeholder values and secrets shorter than 32
  characters are rejected at startup.

## Auth / EventSource

1. `POST /api/v1/realtime/ticket` with the API access JWT and org context (`X-Org-Id` or single-org JWT `orgId`).
2. Connect: `GET /events?ticket=<sse-jwt>` (2-minute `typ=sse` token, same `JWT_SECRET`).

**Frontend: do not rely on native EventSource reconnect.** The browser retries the same URL; after 2 minutes that ticket is dead and reconnect loops on 401. On `error`/`close`, call `POST /api/v1/realtime/ticket` again and open a **new** `EventSource`.

## Verify

```powershell
docker compose --profile go up -d --build realtime-service
```

Metrics: http://localhost:8083/metrics
