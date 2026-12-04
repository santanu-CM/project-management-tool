/**
 * Mention runtime verification - mentions -> in-app + discussion_notify.
 * Run: npx tsx --env-file=.env scripts/verify-discussion-mentions.ts
 *
 * Assertions are scoped to the unique messageId created in this run -
 * they do not depend on cumulative notification history.
 *
 * Requires: API on :3000, Redis, Go notification-service (Mailpit).
 */
import { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const MAILPIT = process.env.MAILPIT_BASE ?? "http://127.0.0.1:8025";
const PASS = seedPassword();

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };

async function req<T>(
  path: string,
  opts: { method?: string; token?: string; orgId?: string; body?: unknown } = {},
): Promise<{ status: number; body: Envelope<T> }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.orgId) headers["X-Org-Id"] = opts.orgId;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${API}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const body = (await res.json()) as Envelope<T>;
  return { status: res.status, body };
}

async function login(email: string) {
  const { status, body } = await req<{
    accessToken: string;
    user: { id: string; email: string };
  }>("/api/v1/auth/login", { method: "POST", body: { email, password: PASS } });
  if (status !== 200 || !body.data?.accessToken) {
    throw new Error(`login failed ${email}: ${status}`);
  }
  return body.data;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
}

const results: string[] = [];
function ok(msg: string) {
  results.push(`PASS: ${msg}`);
  console.log(`PASS: ${msg}`);
}

async function waitForMail(to: string, subjectIncludes: string, sinceMs: number) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT}/api/v1/messages`);
    if (!res.ok) throw new Error(`mailpit ${res.status}`);
    const data = (await res.json()) as {
      messages: { ID: string; To: { Address: string }[]; Subject: string; Created: string }[];
    };
    const hit = data.messages.find(
      (m) =>
        m.To.some((t) => t.Address.toLowerCase() === to.toLowerCase()) &&
        m.Subject.includes(subjectIncludes) &&
        new Date(m.Created).getTime() >= sinceMs - 2000,
    );
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Mailpit timeout waiting for ${to} / ${subjectIncludes}`);
}

/** Notifications whose JSON payload.messageId matches this run's message. */
async function notifsForMessage(
  prisma: PrismaClient,
  orgId: string,
  messageId: string,
  opts?: { userId?: string; type?: "mention" | "discussion_message" },
) {
  const rows = await prisma.notification.findMany({
    where: {
      orgId,
      ...(opts?.userId ? { userId: opts.userId } : {}),
      ...(opts?.type ? { type: opts.type } : {}),
      payload: {
        path: ["messageId"],
        equals: messageId,
      },
    },
  });
  return rows;
}

async function main() {
  const prisma = new PrismaClient();
  const admin = await login("admin-a@acme.example");
  const member = await login("member-a@acme.example");
  ok("logins");

  const orgs = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", {
    token: admin.accessToken,
  });
  const orgId = orgs.body.data!.organizations[0].id;
  const projects = await req<{ projects: { id: string; name: string }[] }>(
    `/api/v1/orgs/${orgId}/projects`,
    { token: admin.accessToken, orgId },
  );
  const projectId = projects.body.data!.projects[0].id;

  const runId = Date.now();
  const topic = await req<{ id: string; title: string }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId,
      body: { title: `Mentions Mentions ${runId}` },
    },
  );
  assert(topic.status === 201 && topic.body.data, "create topic");
  const discussionId = topic.body.data!.id;
  ok("create topic");

  const forged = "00000000-0000-4000-8000-ffffffffffff";
  const bad = await req(
    `/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId,
      body: { body: "nope", mentionUserIds: [forged] },
    },
  );
  assert(bad.status === 400 && bad.body.error?.code === "DISCUSSION_MENTION_INVALID", "forged mention");
  ok("reject forged mentionUserId");

  const beforeMail = Date.now();
  const uniqueBody = `Hey @Member please look - Mentions-${runId}`;
  const posted = await req<{ id: string }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId,
      body: {
        body: uniqueBody,
        mentionUserIds: [member.user.id, member.user.id, admin.user.id],
      },
    },
  );
  assert(posted.status === 201 && posted.body.data, "post with mentions");
  const messageId = posted.body.data!.id;
  ok("post message with mentionUserIds (dedupe + self)");

  const memberMentions = await notifsForMessage(prisma, orgId, messageId, {
    userId: member.user.id,
    type: "mention",
  });
  assert(memberMentions.length === 1, `exactly one mention row for this messageId (got ${memberMentions.length})`);
  const row = memberMentions[0]!;
  const payload = row.payload as Prisma.JsonObject;
  assert(payload.messageId === messageId, "payload.messageId");
  assert(payload.discussionId === discussionId, "payload.discussionId");
  assert(payload.reason === "mention", "payload.reason");
  ok("in-app Notification type=mention (scoped to messageId)");

  const authorMentions = await notifsForMessage(prisma, orgId, messageId, {
    userId: admin.user.id,
    type: "mention",
  });
  assert(authorMentions.length === 0, "author not notified for this messageId");
  ok("author excluded from mention notify");

  const allForMessage = await notifsForMessage(prisma, orgId, messageId);
  assert(allForMessage.length === 1, `only one notification total for messageId (got ${allForMessage.length})`);
  ok("no duplicate notification rows for this message");

  const mail = await waitForMail(member.user.email, "mentioned you", beforeMail);
  assert(mail.Subject.includes("mentioned you"), "mail subject");
  ok(`Mailpit email to member (${mail.ID})`);

  const edit = await req(
    `/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages/${messageId}`,
    {
      method: "PATCH",
      token: admin.accessToken,
      orgId,
      body: { body: `edited - no new notify - Mentions-${runId}` },
    },
  );
  assert(edit.status === 200, "edit ok");
  const afterEdit = await notifsForMessage(prisma, orgId, messageId, {
    userId: member.user.id,
    type: "mention",
  });
  assert(afterEdit.length === 1, "edit does not add mention notifications for this messageId");
  ok("edit does not fan-out mentions");

  const list = await req<{ notifications: { type: string; payload: { messageId?: string } }[] }>(
    `/api/v1/orgs/${orgId}/notifications?limit=50`,
    { token: member.accessToken, orgId },
  );
  assert(list.status === 200, "list notifications");
  const found = list.body.data!.notifications.find(
    (n) => n.type === "mention" && n.payload.messageId === messageId,
  );
  assert(found, "bell list includes mention for this messageId");
  ok("notification bell API returns mention");

  console.log(`\n${results.length} PASS / 0 FAIL`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
