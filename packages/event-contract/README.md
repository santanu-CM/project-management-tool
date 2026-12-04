# Event contract (Node producer, Go consumers)

Redis Stream: `pm.events` (at-least-once).

Each stream entry has one field `data` (JSON).

## Realtime broadcast policy

`realtime-service` must use an **explicit allow-list** of event types it may
push to SSE clients. Do not forward every `pm.events` entry.

Never allow-list (see `NEVER_BROADCAST_TO_REALTIME`):

- `password_reset_requested` (raw `resetToken`)
- `invite_created` (raw `inviteToken`)
- any future invite / credential events

## Logging

Do not log full payloads that contain tokens. Redact `resetToken`,
`inviteToken`, and any future token/credential field before Loki or other logs.

## password_reset_requested (v1)

Published by the Node API after a password-reset token is persisted. Go
notification-service will email the reset link. `resetToken` is the raw
single-use token (hashed at rest in Postgres).

**NEVER broadcast via realtime-service.** Do not log `resetToken`.

## due_date_reminder (v1)

Published by job-service when a task's calendar `due_date` is tomorrow,
today, or overdue in the **assignee's** IANA timezone (`users.timezone`).
`dueDate` is `YYYY-MM-DD` (a DATE, not a timestamptz). Unassigned tasks
are skipped. Payload includes `projectId`, `title`, and `projectName` for
email and in-app notification copy. No tokens in the payload.

Allow-listed for realtime-service SSE. Delivered only to the assignee's SSE
connection (personal filter). notification-service emails this type.

## task_assigned (v1)

Published by the Node API once per newly added assignee. Payload includes
`projectName` for email and in-app copy. Allow-listed for realtime-service
SSE; delivered only to that assignee's connection. notification-service
emails this type.

## comment_added (v1)

Published by the Node API after a task comment is persisted. Payload has no
tokens. Allow-listed for realtime-service SSE. notification-service does not
email this type yet (SSE-only for module 5).

## proof_annotation_changed (v1)

Published by the Node API after a proof annotation is created, edited,
resolved, reopened, or deleted. Payload: `orgId`, `projectId`, `taskId`,
`attachmentId`, `annotationId`, `change`, `actorUserId` - IDs only, never the
annotation body. Allow-listed for realtime-service SSE, delivered org-wide;
clients refetch through the API (project/task visibility enforced there).
No notification-service handling.

## proof_file_uploaded (v1)

Published by the Node API when a Files-section upload completes with
`purpose: "files"` (and, when a new proof version is
uploaded). Payload: `orgId`, `projectId`, `taskId`, `attachmentId`,
`proofRootId`, `version`, `contentType`, `uploadedByUserId` - no filename, no
storage key. Allow-listed for realtime-service SSE, delivered org-wide. No
notification-service handling.

## invite_created (v1)

Published by the Node API after an invite token is persisted (platform first-admin
invite or org-scoped invite). Go notification-service will email the setup/join
link. `inviteToken` is the raw single-use token (hashed at rest in Postgres).

**NEVER broadcast via realtime-service.** Do not log `inviteToken`.
