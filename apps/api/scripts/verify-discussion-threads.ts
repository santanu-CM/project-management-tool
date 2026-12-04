/**
 * Threading runtime verification - one-level threading (replies).
 * Run: npx tsx --env-file=.env scripts/verify-discussion-threads.ts
 *
 * Every assertion is scoped to rows created by this run (topic / message IDs),
 * so it does not depend on cumulative history.
 */
import { PrismaClient } from "@prisma/client";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const EVENTS = process.env.EVENTS_BASE ?? "http://127.0.0.1:8083";
const PASS = seedPassword();

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };
type Msg = {
  id: string;
  discussionId: string;
  parentMessageId: string | null;
  authorId: string;
  body: string;
  replyCount?: number;
};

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

let passed = 0;
function ok(msg: string) {
  passed += 1;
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

type SseEvent = { name?: string; payload?: Record<string, unknown> };

function openSse(ticket: string) {
  const events: SseEvent[] = [];
  const ac = new AbortController();
  const done = fetch(`${EVENTS}/events?ticket=${encodeURIComponent(ticket)}`, {
    signal: ac.signal,
    headers: { Accept: "text/event-stream" },
  })
    .then(async (res) => {
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done: end, value } = await reader.read();
        if (end) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          try {
            events.push(JSON.parse(line.slice(5).trim()) as SseEvent);
          } catch {
            /* ignore */
          }
        }
      }
    })
    .catch(() => undefined);
  return { events, close: () => ac.abort(), done };
}

async function waitFor(pred: () => boolean, ms = 6000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return pred();
}

async function main() {
  const prisma = new PrismaClient();
  const admin = await login("admin-a@acme.example");
  const manager = await login("manager-a@acme.example");
  const member = await login("member-a@acme.example");
  const client = await login("client-a@acme.example");
  const adminB = await login("admin-b@globex.example");

  const orgs = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", {
    token: admin.accessToken,
  });
  const orgId = orgs.body.data!.organizations[0]!.id;
  const orgsB = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", {
    token: adminB.accessToken,
  });
  const orgBId = orgsB.body.data!.organizations[0]!.id;
  const projects = await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgId}/projects`, {
    token: admin.accessToken,
    orgId,
  });
  const projectId = projects.body.data!.projects[0]!.id;
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
  const runId = Date.now();

  // SSE listener (member) for page-sync payload checks.
  const ticket = await req<{ ticket: string }>("/api/v1/realtime/ticket", {
    method: "POST",
    token: member.accessToken,
    orgId,
  });
  const sse = openSse(ticket.body.data!.ticket);
  await new Promise((r) => setTimeout(r, 800));

  // ---- Public topic + root + reply ----
  const topic = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `Threads Verify ${runId}` },
  });
  assert(topic.status === 201, `create topic ${topic.status}`);
  const discussionId = topic.body.data!.id;
  const topicBase = `${base}/${discussionId}`;

  const root = await req<Msg>(`${topicBase}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: `Threads root ${runId}` },
  });
  assert(root.status === 201 && root.body.data!.parentMessageId === null, "root created top-level");
  const rootId = root.body.data!.id;
  ok("top-level message has parentMessageId=null");

  const reply1 = await req<Msg>(`${topicBase}/messages/${rootId}/replies`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: `Threads reply1 ${runId}` },
  });
  assert(reply1.status === 201, `reply create ${reply1.status}`);
  assert(reply1.body.data!.parentMessageId === rootId, "reply parentMessageId");
  assert(reply1.body.data!.replyCount === undefined, "reply has no replyCount");
  const reply1Id = reply1.body.data!.id;
  ok("member reply 201 with parentMessageId");

  const top = await req<{ messages: Msg[] }>(`${topicBase}/messages`, {
    token: member.accessToken,
    orgId,
  });
  assert(top.status === 200, "list top-level");
  assert(!top.body.data!.messages.some((m) => m.id === reply1Id), "reply excluded from top-level");
  const rootRow = top.body.data!.messages.find((m) => m.id === rootId);
  assert(rootRow?.replyCount === 1, `root replyCount=1 (got ${rootRow?.replyCount})`);
  ok("top-level list excludes replies; root replyCount=1");

  const replies = await req<{ messages: Msg[] }>(`${topicBase}/messages/${rootId}/replies`, {
    token: client.accessToken,
    orgId,
  });
  assert(replies.status === 200, "client can read replies");
  assert(
    replies.body.data!.messages.length === 1 && replies.body.data!.messages[0]!.id === reply1Id,
    "replies list = [reply1]",
  );
  ok("replies endpoint returns reply (client read)");

  const topicRow = await req<{ messageCount: number }>(topicBase, {
    token: admin.accessToken,
    orgId,
  });
  assert(topicRow.body.data!.messageCount === 2, `messageCount counts replies (got ${topicRow.body.data!.messageCount})`);
  ok("topic messageCount includes replies");

  // Page sync: reply carries parentMessageId; top-level does not.
  const syncReply = await waitFor(() =>
    sse.events.some(
      (e) =>
        e.name === "discussion_message_added" &&
        e.payload?.messageId === reply1Id &&
        e.payload?.parentMessageId === rootId,
    ),
  );
  assert(syncReply, "SSE discussion_message_added with parentMessageId for reply");
  const rootSync = sse.events.find(
    (e) => e.name === "discussion_message_added" && e.payload?.messageId === rootId,
  );
  assert(rootSync && rootSync.payload?.parentMessageId === undefined, "top-level sync has no parentMessageId");
  ok("SSE page sync: parentMessageId only on replies");

  // ---- Validation / nesting / forged parents ----
  const nested = await req(`${topicBase}/messages/${reply1Id}/replies`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "nested" },
  });
  assert(
    nested.status === 400 && nested.body.error?.code === "DISCUSSION_REPLY_NESTING",
    `nesting 400 (got ${nested.status} ${nested.body.error?.code})`,
  );
  const nestedList = await req(`${topicBase}/messages/${reply1Id}/replies`, {
    token: member.accessToken,
    orgId,
  });
  assert(nestedList.status === 400, "listing replies of a reply is 400");
  ok("one-level nesting enforced (POST + GET)");

  const smuggle = await req(`${topicBase}/messages`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "smuggle", parentMessageId: rootId },
  });
  assert(smuggle.status === 400, `body parentMessageId rejected (got ${smuggle.status})`);
  ok("POST /messages rejects body parentMessageId (strict schema)");

  const ghost = await req(`${topicBase}/messages/00000000-0000-4000-8000-000000000000/replies`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "ghost" },
  });
  assert(
    ghost.status === 404 && ghost.body.error?.code === "DISCUSSION_MESSAGE_NOT_FOUND",
    `unknown parent 404 (got ${ghost.status})`,
  );

  const topic2 = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `Threads Verify other ${runId}` },
  });
  const otherRoot = await req<Msg>(`${base}/${topic2.body.data!.id}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: "other topic root" },
  });
  const crossTopic = await req(`${topicBase}/messages/${otherRoot.body.data!.id}/replies`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "cross topic" },
  });
  assert(
    crossTopic.status === 404 && crossTopic.body.error?.code === "DISCUSSION_MESSAGE_NOT_FOUND",
    `cross-topic parent 404 (got ${crossTopic.status})`,
  );
  ok("forged / cross-topic parent -> 404 DISCUSSION_MESSAGE_NOT_FOUND");

  // ---- Tenant isolation ----
  const bOnA = await req(`${topicBase}/messages/${rootId}/replies`, {
    token: adminB.accessToken,
    orgId,
  });
  assert(bOnA.status === 403, `org B token on org A path 403 (got ${bOnA.status})`);
  const bOnAWrite = await req(`${topicBase}/messages/${rootId}/replies`, {
    method: "POST",
    token: adminB.accessToken,
    orgId,
    body: { body: "cross org" },
  });
  assert(bOnAWrite.status === 403, `org B reply on org A 403 (got ${bOnAWrite.status})`);
  const bOwnHeader = await req(`${topicBase}/messages/${rootId}/replies`, {
    token: adminB.accessToken,
    orgId: orgBId,
  });
  assert(
    bOwnHeader.status === 403 || bOwnHeader.status === 404,
    `org B header on org A path denied (got ${bOwnHeader.status})`,
  );
  ok("cross-org replies read/write denied");

  // ---- Notifications (mention/subscription path) ----
  const adminNotif = await prisma.notification.findMany({
    where: { orgId, userId: admin.user.id, payload: { path: ["messageId"], equals: reply1Id } },
  });
  assert(
    adminNotif.length === 1 && adminNotif[0]!.type === "discussion_message",
    `creator/subscriber notified of reply (got ${adminNotif.length})`,
  );
  const memberSelf = await prisma.notification.count({
    where: { orgId, userId: member.user.id, payload: { path: ["messageId"], equals: reply1Id } },
  });
  assert(memberSelf === 0, "reply author not self-notified");
  const memberSub = await prisma.discussionSubscriber.findFirst({
    where: { orgId, discussionId, userId: member.user.id },
  });
  assert(memberSub, "reply author auto-subscribed");
  ok("reply -> subscriber notification; author excluded + auto-subscribed");

  const mentionReply = await req<Msg>(`${topicBase}/messages/${rootId}/replies`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: `@Client mention in reply ${runId}`, mentionUserIds: [client.user.id] },
  });
  assert(mentionReply.status === 201, "mention reply");
  const mentionReplyId = mentionReply.body.data!.id;
  const clientMention = await prisma.notification.findMany({
    where: { orgId, userId: client.user.id, payload: { path: ["messageId"], equals: mentionReplyId } },
  });
  assert(clientMention.length === 1 && clientMention[0]!.type === "mention", "client mention notif");
  const mentionPayload = clientMention[0]!.payload as { discussionId?: string };
  assert(mentionPayload.discussionId === discussionId, "mention payload topic-level discussionId");
  const memberFan = await prisma.notification.findMany({
    where: { orgId, userId: member.user.id, payload: { path: ["messageId"], equals: mentionReplyId } },
  });
  assert(
    memberFan.length === 1 && memberFan[0]!.type === "discussion_message",
    "subscribed member gets discussion_message for reply",
  );
  ok("mention in reply wins; subscribers fan-out (messageId-scoped)");

  // ---- Replies pagination ----
  const clientReply = await req<Msg>(`${topicBase}/messages/${rootId}/replies`, {
    method: "POST",
    token: client.accessToken,
    orgId,
    body: { body: `Threads client reply ${runId}` },
  });
  assert(clientReply.status === 201, "client can reply");
  ok("client role can reply");

  const page1 = await req<{ messages: Msg[]; nextCursor: string | null }>(
    `${topicBase}/messages/${rootId}/replies?limit=2`,
    { token: member.accessToken, orgId },
  );
  assert(page1.body.data!.messages.length === 2 && page1.body.data!.nextCursor, "replies page 1");
  const page2 = await req<{ messages: Msg[]; nextCursor: string | null }>(
    `${topicBase}/messages/${rootId}/replies?limit=2&cursor=${page1.body.data!.nextCursor}`,
    { token: member.accessToken, orgId },
  );
  const allIds = [...page2.body.data!.messages, ...page1.body.data!.messages].map((m) => m.id);
  assert(
    JSON.stringify(allIds) === JSON.stringify([reply1Id, mentionReplyId, clientReply.body.data!.id]),
    `replies pagination chronological without gaps (got ${allIds.join(",")})`,
  );
  assert(page2.body.data!.nextCursor === null, "replies last page");
  ok("replies cursor pagination (limit=2)");

  // ---- Edit / delete a reply ----
  const edit = await req<Msg>(`${topicBase}/messages/${reply1Id}`, {
    method: "PATCH",
    token: member.accessToken,
    orgId,
    body: { body: `Threads reply1 edited ${runId}` },
  });
  assert(edit.status === 200 && edit.body.data!.parentMessageId === rootId, "reply edit keeps parent");
  const clientEditsOther = await req(`${topicBase}/messages/${reply1Id}`, {
    method: "PATCH",
    token: client.accessToken,
    orgId,
    body: { body: "not mine" },
  });
  assert(clientEditsOther.status === 403, `client cannot edit others' reply (got ${clientEditsOther.status})`);
  const delReply = await req(`${topicBase}/messages/${clientReply.body.data!.id}`, {
    method: "DELETE",
    token: client.accessToken,
    orgId,
  });
  assert(delReply.status === 200, "client deletes own reply");
  const afterDel = await req<{ messages: Msg[] }>(`${topicBase}/messages`, {
    token: member.accessToken,
    orgId,
  });
  assert(afterDel.body.data!.messages.find((m) => m.id === rootId)?.replyCount === 2, "replyCount after reply delete = 2");
  ok("reply edit/delete keeps existing message permissions; replyCount updates");

  // ---- Archived read-only ----
  await req(`${topicBase}/archive`, { method: "POST", token: admin.accessToken, orgId });
  const archReply = await req(`${topicBase}/messages/${rootId}/replies`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "archived" },
  });
  assert(
    archReply.status === 409 && archReply.body.error?.code === "DISCUSSION_ARCHIVED",
    `archived reply 409 (got ${archReply.status})`,
  );
  const archRead = await req(`${topicBase}/messages/${rootId}/replies`, {
    token: member.accessToken,
    orgId,
  });
  assert(archRead.status === 200, "archived replies readable");
  await req(`${topicBase}/unarchive`, { method: "POST", token: admin.accessToken, orgId });
  ok("archived: replies readable, reply creation 409");

  // ---- Parent delete cascade ----
  const delRoot = await req(`${topicBase}/messages/${rootId}`, {
    method: "DELETE",
    token: admin.accessToken,
    orgId,
  });
  assert(delRoot.status === 200, "delete root");
  const orphans = await prisma.discussionMessage.count({ where: { orgId, parentMessageId: rootId } });
  assert(orphans === 0, "replies cascaded");
  const audit = await prisma.auditLog.findFirst({
    where: { orgId, resourceId: rootId, action: "discussion_message.deleted" },
    orderBy: { createdAt: "desc" },
  });
  const auditMeta = (audit?.metadata ?? {}) as { deletedReplyCount?: number };
  assert(auditMeta.deletedReplyCount === 2, `audit deletedReplyCount=2 (got ${auditMeta.deletedReplyCount})`);
  const afterCascade = await req<{ messageCount: number }>(topicBase, {
    token: admin.accessToken,
    orgId,
  });
  assert(afterCascade.body.data!.messageCount === 0, `messageCount 0 after cascade (got ${afterCascade.body.data!.messageCount})`);
  const goneReplies = await req(`${topicBase}/messages/${rootId}/replies`, {
    token: member.accessToken,
    orgId,
  });
  assert(goneReplies.status === 404, "replies of deleted root -> 404");
  ok("parent delete cascades replies; audit deletedReplyCount; messageCount recomputed");

  // ---- Private topic (private visibility rules) ----
  const priv = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `Threads Private ${runId}`, visibility: "private", participantUserIds: [member.user.id] },
  });
  assert(priv.status === 201, `private topic create ${priv.status}`);
  const privBase = `${base}/${priv.body.data!.id}`;
  const privRoot = await req<Msg>(`${privBase}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: "private root" },
  });
  const privRootId = privRoot.body.data!.id;
  const memberPrivReply = await req<Msg>(`${privBase}/messages/${privRootId}/replies`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "private reply" },
  });
  assert(memberPrivReply.status === 201, "participant can reply");
  const clientPrivRead = await req(`${privBase}/messages/${privRootId}/replies`, {
    token: client.accessToken,
    orgId,
  });
  assert(clientPrivRead.status === 404, `non-participant replies read 404 (got ${clientPrivRead.status})`);
  const clientPrivWrite = await req(`${privBase}/messages/${privRootId}/replies`, {
    method: "POST",
    token: client.accessToken,
    orgId,
    body: { body: "no" },
  });
  assert(clientPrivWrite.status === 404, `non-participant reply 404 (got ${clientPrivWrite.status})`);
  const managerPrivRead = await req<{ messages: Msg[] }>(`${privBase}/messages/${privRootId}/replies`, {
    token: manager.accessToken,
    orgId,
  });
  assert(managerPrivRead.status === 200 && managerPrivRead.body.data!.messages.length === 1, "manager bypass read");
  const privMentionClient = await req(`${privBase}/messages/${privRootId}/replies`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "@Client", mentionUserIds: [client.user.id] },
  });
  assert(
    privMentionClient.status === 400 && privMentionClient.body.error?.code === "DISCUSSION_MENTION_INVALID",
    `private reply cannot mention non-participant (got ${privMentionClient.status})`,
  );
  const privSync = await waitFor(() =>
    sse.events.some(
      (e) =>
        e.name === "discussion_message_added" &&
        e.payload?.discussionId === priv.body.data!.id &&
        e.payload?.parentMessageId === privRootId &&
        e.payload?.recipientUserId === member.user.id,
    ),
  );
  assert(privSync, "private reply page sync is per-reader with parentMessageId");
  ok("private topic: participant/admin/manager allowed, non-participant 404, mentions participant-only");

  sse.close();
  console.log("\n========== SUMMARY ==========");
  console.log(`All threading runtime checks passed (${passed} groups).`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
