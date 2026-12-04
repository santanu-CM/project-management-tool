# CodersMind Project Management Tool

Internal multi-tenant project management tool (ProofHub-style). This is **not** a public self-serve SaaS: there is no public signup, billing, or plan gating. Client organizations are provisioned by us.

This repo is a **monorepo**: Node API, React frontend, Go services, and Docker/infra config live together.

## Stack

| Layer | Choice |
| --- | --- |
| API | Node.js + **Fastify** + TypeScript |
| Frontend | React (Vite) + TypeScript + TailwindCSS |
| Go services | notifications, background jobs, realtime (SSE) |
| Database | PostgreSQL (`timestamptz` UTC) + **Prisma** |
| Cache / broker | Redis |
| Object storage | Cloudflare R2 (hosted; separate `pm-tool-dev` bucket in local/dev) |
| Local mail | Mailpit (catch-all SMTP; Google Workspace SMTP is not wired yet) |
| Reverse proxy | Nginx |
| Orchestration | Docker Compose |

## Repository layout

```
apps/api                     Fastify API (Prisma): auth, orgs/invites, projects, tasks, comments,
                             attachments, time, Gantt, notifications, overview, discussions, proofing
apps/web                     React frontend (Vite + Tailwind): app shell, projects, board/table/Gantt,
                             task detail, overview, discussion, proofing, team
services/notification-service
services/job-service
services/realtime-service
packages/event-contract      Shared Node/Go event schema
packages/redisutil           Shared Go Redis startup ping/retry used by all Go services
infra/                       Nginx + observability configs (later)
docker-compose.yml           Local stack skeleton
```

## Prerequisites

- Git
- Docker Desktop (or Docker Engine + Compose v2)
- Node.js 22+ (for Prisma migrate/seed under `apps/api`)

Go is **not** required on the host: the Go services build and run in Docker.
To run their tests without installing Go:

```bash
docker run --rm -v "$PWD:/src:ro" -e GOFLAGS=-buildvcs=false -e GOCACHE=/tmp/gocache -w /src/services/realtime-service golang:1.22-alpine go test ./...
```

## Local setup

1. Clone the repo and use the `dev` branch:

   ```bash
   git clone https://github.com/santanu-CM/codersmind-pm-tool.git
   cd codersmind-pm-tool
   git checkout dev
   ```

2. Copy environment defaults:

   ```bash
   cp .env.example .env
   ```

   PowerShell:

   ```powershell
   Copy-Item .env.example .env
   ```

   Set `POSTGRES_PASSWORD` and `MINIO_ROOT_PASSWORD` (at least 8 characters) in
   `.env`; Compose will not start without them. In `apps/api/.env` (step 5), put the
   Postgres password in `DATABASE_URL`, set `R2_SECRET_ACCESS_KEY` to the MinIO
   password, and choose a `SEED_PASSWORD`.

3. Start local infrastructure:

   ```bash
   docker compose up -d
   ```

4. Confirm the default services:

   | Service | Check |
   | --- | --- |
   | Postgres | `localhost:5433` (user/db: `pmtool` / `pmtool`, password: `POSTGRES_PASSWORD`) - host 5433 maps to container 5432 so Windows `postgresql-x64-18` can keep 5432 |
   | Redis | `localhost:6380` (host 6380 maps to container 6379 so Windows/WSL can keep 6379) |
   | Mailpit UI | http://localhost:8025 - SMTP on `localhost:1025` |
   | MinIO | S3 API `localhost:9000`, console http://localhost:9001 (user `pmtool`, password: `MINIO_ROOT_PASSWORD`), bucket `pm-tool-dev` created by `minio-init` |

   ```bash
   docker compose ps
   ```

5. Apply the Prisma schema and seed local fixtures (two orgs for tenant-isolation tests):

   ```bash
   cd apps/api
   cp .env.example .env
   npm install
   npx prisma migrate deploy
   npx prisma db seed
   ```

   PowerShell (from `apps/api`):

   ```powershell
   Copy-Item .env.example .env
   npm install
   npx prisma migrate deploy
   npx prisma db seed
   ```

   Every seeded local user gets the password set in `SEED_PASSWORD` (`apps/api/.env`).

   | Account | Email |
   | --- | --- |
   | Platform super-admin | `platform@codersmind.local` |
   | Acme admin | `admin-a@acme.example` |
   | Acme member | `member-a@acme.example` |
   | Globex admin | `admin-b@globex.example` |
   | Globex member | `member-b@globex.example` |

   Do not let later `prisma migrate dev` drop `search_vector` - those generated columns live only in SQL.
   The same applies to the SQL-only CHECK constraints and partial unique indexes (for example
   `task_attachments_file_not_on_comment`). Use `prisma migrate deploy` to apply migrations.

6. Start the API (from `apps/api`):

   ```bash
   npm run dev
   ```

   Auth (no public register). Login:

   ```bash
   curl -X POST http://localhost:3000/api/v1/auth/login \
     -H "Content-Type: application/json" \
     -d "{\"email\":\"admin-a@acme.example\",\"password\":\"<SEED_PASSWORD>\"}"
   ```

   API tests: `npm test` in `apps/api` (a few concurrency tests use the local Postgres).
   Type-check: `npx tsc --noEmit`.

   If Prisma reports `P1001: Can't reach database server at localhost:5433` while
   Docker is healthy, IPv6 `localhost` is not reachable on your machine - use
   `127.0.0.1` in `DATABASE_URL` and `REDIS_URL` instead.

7. Start the frontend (from `apps/web`):

   ```bash
   npm install
   npm run dev
   ```

   http://localhost:5173 - Vite proxies `/api` to the host API on port 3000.
   Sign in with a seed account (e.g. `admin-a@acme.example` with your `SEED_PASSWORD`).
   There is no public register page. Invite links use `/invite/accept?token=...`.
   Password reset links use `/reset-password?token=...`.

Stop Compose:

```bash
docker compose down
```

Data for Postgres, Redis, and MinIO lives in named Docker volumes (survives `down`; use `docker compose down -v` only if you intend to wipe local data).

## Git workflow

Two branches only for MVP:

- **`dev`** - default branch; all local work and feature commits land here.
- **`production`** - what will be deployed to the VPS later. Update it only by merging from `dev` after testing.

Do not commit directly to `production`. Do not commit `.env` files.

## What is not built yet

The Compose file includes **stubs** (Compose profiles) for the API, Nginx, PgBouncer, and the observability stack. They do not start with a plain `docker compose up -d`.

Notification-service (Mailpit only, not Workspace SMTP):

```bash
docker compose --profile go up -d --build notification-service
```

Then request a password reset against the host API and open http://localhost:8025. See `services/notification-service/README.md`.

Job-service (due-date reminders, nightly project burnup snapshots, file-cleanup stub):

```bash
docker compose --profile go up -d --build job-service
```

Metrics: http://localhost:8082/metrics. See `services/job-service/README.md`.

Realtime-service (SSE; ticket from the host API):

```bash
docker compose --profile go up -d --build realtime-service
```

1. `POST /api/v1/realtime/ticket` with an access JWT (org context required).
2. `GET http://localhost:8083/events?ticket=<sse-jwt>`.

Frontend must re-request a ticket and open a new EventSource on error - native reconnect retries the same expired ticket. See `services/realtime-service/README.md`.

Metrics: http://localhost:8083/metrics.

After changing Go code, rebuild the service image (`--build`); a running container keeps
the old binary until then.

Not in this repo yet:

- Global search, the five fixed reports, CSV import (background job + wizard)
- Project Files / Time / Calendar tabs, Home dashboard, Everything views
- API and web Dockerfiles, Nginx config, PgBouncer wiring, observability configs
- GitHub Actions CI/CD
- Real Cloudflare R2 or Google Workspace SMTP credentials (notification-service
  supports SMTP auth + TLS via `SMTP_TLS`, `SMTP_USERNAME`, `SMTP_PASSWORD`)
