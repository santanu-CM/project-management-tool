/**
 * Subscription runtime verification - subscribers + fan-out union.
 * Run: npx tsx --env-file=.env scripts/verify-discussion-subscriptions.ts
 *
 * Notification assertions are scoped to each run's messageId via Prisma
 * payload.messageId - they do not depend on cumulative notification history
 * or list-limit races against older rows.
 */
import { PrismaClient } from "@prisma/client";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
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
  return { status: res.status, body: (await res.json()) as Envelope<T> };
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function ok(msg: string) {
  console.log(`PASS: ${msg}`);
}

async function login(email: string) {
  const res = await req<{ accessToken: string; user: { id: string } }>("/api/v1/auth/login", {
    method: "POST",
    body: { email, password: PASS },
  });
  assert(res.status === 200 && res.body.data, `login ${email}`);
  return res.body.data;
}

async function notifsForMessage(
  prisma: PrismaClient,
  orgId: string,
  messageId: string,
  opts?: { userId?: string; type?: "mention" | "discussion_message" },
) {
  return prisma.notification.findMany({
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
}

async function main() {
  const prisma = new PrismaClient();
  const admin = await login("admin-a@acme.example");
  const member = await login("member-a@acme.example");
  const client = await login("client-a@acme.example");
  const orgs = await req<{ organizations: { id: string; name: string }[] }>("/api/v1/orgs", {
    token: admin.accessToken,
  });
  const orgId = orgs.body.data!.organizations[0]!.id;
  const projects = await req<{ projects: { id: string; name: string }[] }>(
    `/api/v1/orgs/${orgId}/projects`,
    { token: admin.accessToken, orgId },
  );
  const projectId = projects.body.data!.projects[0]!.id;
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
  const runId = Date.now();

  const created = await req<{ id: string; title: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `Subs Verify ${runId}` },
  });
  assert(created.status === 201, `create topic ${created.status}`);
  const discussionId = created.body.data!.id;
  ok("create topic");

  const subs0 = await req<{ subscribed: boolean; subscribers: { userId: string }[] }>(
    `${base}/${discussionId}/subscribers`,
    { token: admin.accessToken, orgId },
  );
  assert(subs0.body.data!.subscribed === true, "creator subscribed");
  assert(
    subs0.body.data!.subscribers.some((s) => s.userId === admin.user.id),
    "creator in list",
  );
  ok("creator auto-subscribe");

  const memberSub = await req(`${base}/${discussionId}/subscribers/me`, {
    method: "POST",
    token: member.accessToken,
    orgId,
  });
  assert(memberSub.status === 200, "member subscribe");
  const clientSub = await req(`${base}/${discussionId}/subscribers/me`, {
    method: "POST",
    token: client.accessToken,
    orgId,
  });
  assert(clientSub.status === 200, "client subscribe");
  ok("member + client subscribe");

  const dup = await req(`${base}/${discussionId}/subscribers/me`, {
    method: "POST",
    token: member.accessToken,
    orgId,
  });
  assert(dup.status === 200, "duplicate subscribe ok");
  const list = await req<{ subscribers: { userId: string }[] }>(
    `${base}/${discussionId}/subscribers`,
    { token: member.accessToken, orgId },
  );
  const ids = list.body.data!.subscribers.map((s) => s.userId);
  assert(new Set(ids).size === ids.length, "no duplicate subscriber rows");
  assert(ids.includes(member.user.id) && ids.includes(client.user.id), "list has both");
  ok("subscriber list + idempotent subscribe");

  // Subscription fan-out: admin posts without mentions -> member+client get discussion_message
  const msg = await req<{ id: string }>(`${base}/${discussionId}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: `Subscription fan-out ${runId}` },
  });
  assert(msg.status === 201 && msg.body.data, "post message");
  const fanoutMessageId = msg.body.data!.id;

  const memberFanout = await notifsForMessage(prisma, orgId, fanoutMessageId, {
    userId: member.user.id,
    type: "discussion_message",
  });
  assert(memberFanout.length === 1, `member discussion_message for messageId (got ${memberFanout.length})`);
  const memberPayload = memberFanout[0]!.payload as { reason?: string; discussionId?: string };
  assert(memberPayload.reason === "subscription", "member reason=subscription");
  assert(memberPayload.discussionId === discussionId, "member payload.discussionId");

  const clientFanout = await notifsForMessage(prisma, orgId, fanoutMessageId, {
    userId: client.user.id,
    type: "discussion_message",
  });
  assert(clientFanout.length === 1, `client discussion_message for messageId (got ${clientFanout.length})`);

  const authorFanout = await notifsForMessage(prisma, orgId, fanoutMessageId, {
    userId: admin.user.id,
  });
  assert(authorFanout.length === 0, "author no self notify for fan-out messageId");

  const allFanout = await notifsForMessage(prisma, orgId, fanoutMessageId);
  assert(allFanout.length === 2, `exactly 2 notifs for fan-out messageId (got ${allFanout.length})`);
  ok("subscription notification + author excluded (messageId-scoped)");

  // Mention + subscriber: member gets mention (not duplicate subscription)
  const mentionMsg = await req<{ id: string }>(`${base}/${discussionId}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: `Subs mention wins ${runId}`, mentionUserIds: [member.user.id] },
  });
  assert(mentionMsg.status === 201 && mentionMsg.body.data, "mention post");
  const mentionMessageId = mentionMsg.body.data!.id;

  const memberMention = await notifsForMessage(prisma, orgId, mentionMessageId, {
    userId: member.user.id,
  });
  assert(memberMention.length === 1, `exactly one notif for member on mention messageId (got ${memberMention.length})`);
  assert(memberMention[0]!.type === "mention", "mention wins type");
  const mentionPayload = memberMention[0]!.payload as { reason?: string };
  assert(mentionPayload.reason === "mention", "mention wins reason");

  const memberSubType = await notifsForMessage(prisma, orgId, mentionMessageId, {
    userId: member.user.id,
    type: "discussion_message",
  });
  assert(memberSubType.length === 0, "no duplicate discussion_message when mention wins");
  ok("mention + subscriber dedupe (mention wins, messageId-scoped)");

  // Unsubscribe -> no subscription notify
  await req(`${base}/${discussionId}/subscribers/me`, {
    method: "DELETE",
    token: member.accessToken,
    orgId,
  });
  const afterUnsub = await req<{ id: string }>(`${base}/${discussionId}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: `after unsubscribe ${runId}` },
  });
  assert(afterUnsub.status === 201 && afterUnsub.body.data, "post after unsubscribe");
  const unsubMessageId = afterUnsub.body.data!.id;
  const memberAfterUnsub = await notifsForMessage(prisma, orgId, unsubMessageId, {
    userId: member.user.id,
  });
  assert(memberAfterUnsub.length === 0, "no notify after unsubscribe for this messageId");
  const clientAfterUnsub = await notifsForMessage(prisma, orgId, unsubMessageId, {
    userId: client.user.id,
    type: "discussion_message",
  });
  assert(clientAfterUnsub.length === 1, "still-subscribed client notified for this messageId");
  ok("unsubscribe stops subscription notify (messageId-scoped)");

  // Archived: cannot subscribe
  await req(`${base}/${discussionId}/archive`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
  });
  const archSub = await req(`${base}/${discussionId}/subscribers/me`, {
    method: "POST",
    token: client.accessToken,
    orgId,
  });
  assert(archSub.status === 409, "archived subscribe blocked");
  const archUnsub = await req(`${base}/${discussionId}/subscribers/me`, {
    method: "DELETE",
    token: client.accessToken,
    orgId,
  });
  assert(archUnsub.status === 200, "archived unsubscribe ok");
  ok("archived lifecycle subscribe rules");

  // Trash / restore keep rows
  await req(`${base}/${discussionId}/unarchive`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
  });
  await req(`${base}/${discussionId}/subscribers/me`, {
    method: "POST",
    token: client.accessToken,
    orgId,
  });
  await req(`${base}/${discussionId}/trash`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
  });
  await req(`${base}/${discussionId}/restore`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
  });
  const afterRestore = await req<{ subscribers: { userId: string }[] }>(
    `${base}/${discussionId}/subscribers`,
    { token: admin.accessToken, orgId },
  );
  assert(
    afterRestore.body.data!.subscribers.some((s) => s.userId === client.user.id),
    "client still subscribed after restore",
  );
  ok("restore retains subscribers");

  console.log("\n========== SUMMARY ==========");
  console.log("All subscription runtime checks passed.");
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
