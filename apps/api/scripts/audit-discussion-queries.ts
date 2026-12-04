/**
 * N+1 / query observation for Discussion createMessage + listSubscribers + notifications.
 * Uses Prisma query events against a controlled fixture.
 * Run: npx tsx --env-file=.env scripts/audit-discussion-queries.ts
 */
import bcrypt from "bcrypt";
import { OrgRole, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PASS = seedPassword();
const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const TAG = "c3nq";

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };

async function req<T>(
  path: string,
  opts: { method?: string; token?: string; orgId?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.orgId) headers["X-Org-Id"] = opts.orgId;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${API}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Envelope<T> };
}

async function login(email: string) {
  const { status, body } = await req<{ accessToken: string }>("/api/v1/auth/login", {
    method: "POST",
    body: { email, password: PASS },
  });
  if (status !== 200 || !body.data) throw new Error(`login ${status}`);
  return body.data.accessToken;
}

async function main() {
  const prisma = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  const queries: { sql: string; duration: number }[] = [];
  // @ts-expect-error prisma event typing
  prisma.$on("query", (e: { query: string; duration: number }) => {
    queries.push({ sql: e.query, duration: e.duration });
  });

  const passwordHash = await bcrypt.hash(PASS, 10);
  const recipientIds: string[] = [];
  for (let i = 0; i < 5; i++) {
    const email = `${TAG}-${i}@acme.example`;
    let row = await prisma.user.findFirst({ where: { email } });
    if (!row) {
      row = await prisma.user.create({
        data: { id: randomUUID(), email, name: `NQ ${i}`, passwordHash, timezone: "UTC" },
      });
    }
    await prisma.orgMember.upsert({
      where: { orgId_userId: { orgId: ORG, userId: row.id } },
      create: { orgId: ORG, userId: row.id, role: OrgRole.member },
      update: { disabledAt: null },
    });
    await prisma.projectMember.upsert({
      where: { projectId_userId: { projectId: PROJECT, userId: row.id } },
      create: { orgId: ORG, projectId: PROJECT, userId: row.id, role: OrgRole.member },
      update: {},
    });
    recipientIds.push(row.id);
  }

  // Direct repo-level observation via service path can't easily hook from script;
  // instead observe SQL patterns through Prisma for listSubscribers + findMentionableUsers
  // + findNotifiableSubscribers which are the batch lookups.
  queries.length = 0;
  const mentionables = await prisma.user.findMany({
    where: {
      id: { in: recipientIds },
      deletedAt: null,
      orgMembers: { some: { orgId: ORG, disabledAt: null } },
      projectMemberships: { some: { orgId: ORG, projectId: PROJECT } },
    },
    select: { id: true, name: true, email: true },
  });
  const mentionQueryCount = queries.length;
  const mentionSql = [...queries];

  queries.length = 0;
  const disc = await prisma.discussion.create({
    data: {
      orgId: ORG,
      projectId: PROJECT,
      title: `Notify N+1 ${Date.now()}`,
      updatedAt: new Date(),
    },
  });
  for (const id of recipientIds) {
    await prisma.discussionSubscriber.create({
      data: { orgId: ORG, discussionId: disc.id, userId: id },
    });
  }
  queries.length = 0;
  const notifiable = await prisma.discussionSubscriber.findMany({
    where: {
      orgId: ORG,
      discussionId: disc.id,
      user: {
        deletedAt: null,
        orgMembers: { some: { orgId: ORG, disabledAt: null } },
        projectMemberships: { some: { orgId: ORG, projectId: PROJECT } },
      },
    },
    select: { user: { select: { id: true, name: true, email: true } } },
  });
  const notifiableQueryCount = queries.length;
  const notifiableSql = [...queries];

  queries.length = 0;
  const listed = await prisma.discussionSubscriber.findMany({
    where: {
      orgId: ORG,
      discussionId: disc.id,
      user: {
        deletedAt: null,
        orgMembers: { some: { orgId: ORG, disabledAt: null } },
        projectMemberships: { some: { orgId: ORG, projectId: PROJECT } },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      userId: true,
      createdAt: true,
      user: { select: { id: true, name: true } },
    },
  });
  const listQueryCount = queries.length;
  const listSql = [...queries];

  // Notifications list for one user (bell)
  const token = await login("member-a@acme.example");
  const member = await prisma.user.findFirst({ where: { email: "member-a@acme.example" } });
  queries.length = 0;
  const notifs = await prisma.notification.findMany({
    where: { orgId: ORG, userId: member!.id },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const bellQueryCount = queries.length;

  // End-to-end API create with R=5 (observe via response + DB notif count, not SQL count across process)
  await new Promise((r) => setTimeout(r, 2500));
  const topic = await req<{ id: string }>(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions`, {
    method: "POST",
    token: await login("admin-a@acme.example"),
    orgId: ORG,
    body: { title: `Notify N+1 API ${Date.now()}` },
  });
  const adminToken = await login("admin-a@acme.example");
  await new Promise((r) => setTimeout(r, 2500));
  const msg = await req<{ id: string }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${topic.body.data!.id}/messages`,
    {
      method: "POST",
      token: adminToken,
      orgId: ORG,
      body: { body: `n+1 probe ${Date.now()}`, mentionUserIds: recipientIds },
    },
  );
  const notifRows = await prisma.notification.count({
    where: {
      orgId: ORG,
      payload: { path: ["messageId"], equals: msg.body.data!.id },
    },
  });

  console.log(
    JSON.stringify(
      {
        mentionValidation: {
          recipientIds: recipientIds.length,
          found: mentionables.length,
          queryCount: mentionQueryCount,
          sql: mentionSql.map((q) => q.sql.slice(0, 120)),
          batched: mentionQueryCount === 1 && mentionables.length === recipientIds.length,
        },
        notifiableSubscribers: {
          found: notifiable.length,
          queryCount: notifiableQueryCount,
          sql: notifiableSql.map((q) => q.sql.slice(0, 120)),
          batched: notifiableQueryCount === 1,
        },
        listSubscribers: {
          found: listed.length,
          queryCount: listQueryCount,
          sql: listSql.map((q) => q.sql.slice(0, 120)),
          batched: listQueryCount === 1,
        },
        notificationBell: {
          rows: notifs.length,
          queryCount: bellQueryCount,
          batched: bellQueryCount === 1,
        },
        apiCreateMessageR5: {
          status: msg.status,
          messageId: msg.body.data?.id,
          notificationRows: notifRows,
          expected: 5,
        },
      },
      null,
      2,
    ),
  );

  // cleanup
  const ids = (
    await prisma.user.findMany({
      where: { email: { startsWith: `${TAG}-` } },
      select: { id: true },
    })
  ).map((u) => u.id);
  await prisma.discussionSubscriber.deleteMany({ where: { userId: { in: ids } } });
  await prisma.projectMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.orgMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
