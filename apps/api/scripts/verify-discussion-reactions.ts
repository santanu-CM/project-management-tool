/**
 * Reaction runtime verification - message reactions.
 * Run: npx tsx --env-file=.env scripts/verify-discussion-reactions.ts
 *
 * Every assertion is scoped to rows created by this run (topic / message IDs),
 * so it does not depend on cumulative history. Stays under the 30/min
 * per-route write limit (≈20 PUT, ≈7 DELETE).
 */
import { PrismaClient } from "@prisma/client";
import { createClient } from "redis";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const EVENTS = process.env.EVENTS_BASE ?? "http://127.0.0.1:8083";
const PASS = seedPassword();
const TYPES = ["thumbs_up", "heart", "laugh", "celebrate", "eyes", "check"] as const;

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };
type Reaction = { type: string; count: number; reactedByMe: boolean };
type Msg = { id: string; discussionId: string; parentMessageId: string | null; reactions: Reaction[] };
type ReactionResult = { messageId: string; reactions: Reaction[] };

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
  assert(res.status === 200 && res.body.data, `login ${email} (${res.status})`);
  return res.body.data;
}

type SseEvent = { name?: string; payload?: Record<string, unknown> };

function openSse(ticket: string) {
  const events: SseEvent[] = [];
  const ac = new AbortController();
  void fetch(`${EVENTS}/events?ticket=${encodeURIComponent(ticket)}`, {
    signal: ac.signal,
    headers: { Accept: "text/event-stream" },
  })
    .then(async (res) => {
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          try {
            events.push(JSON.parse(line.slice(5).trim()) as SseEvent);
          } catch {
            /* heartbeat / non-JSON */
          }
        }
      }
    })
    .catch(() => undefined);
  return { events, close: () => ac.abort() };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function summary(reactions: Reaction[]) {
  return reactions.map((r) => `${r.type}:${r.count}:${r.reactedByMe ? "me" : "-"}`).join(",");
}

async function main() {
  const prisma = new PrismaClient();
  const redis = createClient({ url: process.env.REDIS_URL ?? "redis://localhost:6380" });
  await redis.connect();

  const admin = await login("admin-a@acme.example");
  const manager = await login("manager-a@acme.example");
  const member = await login("member-a@acme.example");
  const client = await login("client-a@acme.example");
  const adminB = await login("admin-b@globex.example");

  const orgs = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", {
    token: admin.accessToken,
  });
  const orgId = orgs.body.data!.organizations[0]!.id;
  const projects = await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgId}/projects`, {
    token: admin.accessToken,
    orgId,
  });
  const projectId = projects.body.data!.projects[0]!.id;
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
  const runId = Date.now();

  // ---- Fixtures: public topic + root + reply; private topic + root ----
  const topic = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `Reactions Verify ${runId}` },
  });
  assert(topic.status === 201, `create topic ${topic.status}`);
  const discussionId = topic.body.data!.id;
  const topicBase = `${base}/${discussionId}`;
  const root = await req<Msg>(`${topicBase}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: `Reactions root ${runId}` },
  });
  assert(root.status === 201, `root ${root.status}`);
  assert(Array.isArray(root.body.data!.reactions) && root.body.data!.reactions.length === 0, "new message reactions=[]");
  const rootId = root.body.data!.id;
  const reply = await req<Msg>(`${topicBase}/messages/${rootId}/replies`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: `Reactions reply ${runId}` },
  });
  assert(reply.status === 201, `reply ${reply.status}`);
  const replyId = reply.body.data!.id;

  const priv = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `Reactions Private ${runId}`, visibility: "private", participantUserIds: [member.user.id] },
  });
  assert(priv.status === 201, `private topic ${priv.status}`);
  const privId = priv.body.data!.id;
  const privBase = `${base}/${privId}`;
  const privRoot = await req<Msg>(`${privBase}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: "Reactions private root" },
  });
  const privRootId = privRoot.body.data!.id;
  ok("fixtures created; new messages carry reactions=[]");

  // ---- Baselines for side-effect checks ----
  const ticket = await req<{ ticket: string }>("/api/v1/realtime/ticket", {
    method: "POST",
    token: member.accessToken,
    orgId,
  });
  const sse = openSse(ticket.body.data!.ticket);
  await sleep(800);
  const sseBaseline = sse.events.length;
  const lastEntry = await redis.xRevRange("pm.events", "+", "-", { COUNT: 1 });
  const streamStart = lastEntry[0]?.id ?? "0-0";
  const t0 = new Date();
  const topicBefore = await prisma.discussion.findUniqueOrThrow({ where: { id: discussionId } });
  const privBefore = await prisma.discussion.findUniqueOrThrow({ where: { id: privId } });
  const rootBefore = await prisma.discussionMessage.findUniqueOrThrow({ where: { id: rootId } });
  const reactionUrl = (tb: string, messageId: string, type: string) =>
    `${tb}/messages/${messageId}/reactions/${type}`;

  // ---- All six types, fixed order ----
  let last: ReactionResult | null = null;
  for (const type of TYPES) {
    const res = await req<ReactionResult>(reactionUrl(topicBase, rootId, type), {
      method: "PUT",
      token: admin.accessToken,
      orgId,
    });
    assert(res.status === 200, `PUT ${type} ${res.status}`);
    last = res.body.data!;
  }
  assert(last!.messageId === rootId, "response messageId");
  assert(
    JSON.stringify(last!.reactions) ===
      JSON.stringify(TYPES.map((type) => ({ type, count: 1, reactedByMe: true }))),
    `six types in fixed order (got ${summary(last!.reactions)})`,
  );
  ok("all six types accepted; response { messageId, reactions[] } in fixed order");

  // ---- Duplicate PUT ----
  const dup = await req<ReactionResult>(reactionUrl(topicBase, rootId, "thumbs_up"), {
    method: "PUT",
    token: admin.accessToken,
    orgId,
  });
  assert(dup.status === 200, "duplicate PUT 200");
  assert(dup.body.data!.reactions.find((r) => r.type === "thumbs_up")!.count === 1, "duplicate PUT count stays 1");
  const dupRows = await prisma.discussionMessageReaction.count({
    where: { messageId: rootId, userId: admin.user.id, type: "thumbs_up" },
  });
  assert(dupRows === 1, `one DB row for (message,user,type) (got ${dupRows})`);
  ok("duplicate PUT is a no-op (200, count 1, one DB row)");

  // ---- Second user: same + different type; reactedByMe per viewer ----
  await req(reactionUrl(topicBase, rootId, "thumbs_up"), { method: "PUT", token: member.accessToken, orgId });
  const memberHeart = await req<ReactionResult>(reactionUrl(topicBase, rootId, "heart"), {
    method: "PUT",
    token: member.accessToken,
    orgId,
  });
  assert(
    summary(memberHeart.body.data!.reactions) ===
      "thumbs_up:2:me,heart:2:me,laugh:1:-,celebrate:1:-,eyes:1:-,check:1:-",
    `member view after 2 reactions (got ${summary(memberHeart.body.data!.reactions)})`,
  );
  const adminList = await req<{ messages: Msg[] }>(`${topicBase}/messages`, { token: admin.accessToken, orgId });
  const adminRoot = adminList.body.data!.messages.find((m) => m.id === rootId)!;
  assert(
    summary(adminRoot.reactions) === "thumbs_up:2:me,heart:2:me,laugh:1:me,celebrate:1:me,eyes:1:me,check:1:me",
    `admin list view (got ${summary(adminRoot.reactions)})`,
  );
  const managerList = await req<{ messages: Msg[] }>(`${topicBase}/messages`, { token: manager.accessToken, orgId });
  const managerRoot = managerList.body.data!.messages.find((m) => m.id === rootId)!;
  assert(managerRoot.reactions.every((r) => !r.reactedByMe), "non-reactor sees reactedByMe=false everywhere");
  ok("multiple types per user; counts aggregate; reactedByMe per viewer (list + mutation)");

  // ---- Client reacts on a reply ----
  const clientEyes = await req<ReactionResult>(reactionUrl(topicBase, replyId, "eyes"), {
    method: "PUT",
    token: client.accessToken,
    orgId,
  });
  assert(clientEyes.status === 200, `client PUT on reply ${clientEyes.status}`);
  const clientReplies = await req<{ messages: Msg[] }>(`${topicBase}/messages/${rootId}/replies`, {
    token: client.accessToken,
    orgId,
  });
  assert(
    summary(clientReplies.body.data!.messages[0]!.reactions) === "eyes:1:me",
    "reply list carries reactions for client",
  );
  ok("client can react (reply); replies list returns reactions");

  // ---- DELETE: real change, idempotent repeat, never-had ----
  const del1 = await req<ReactionResult>(reactionUrl(topicBase, rootId, "laugh"), {
    method: "DELETE",
    token: admin.accessToken,
    orgId,
  });
  assert(del1.status === 200 && !del1.body.data!.reactions.some((r) => r.type === "laugh"), "laugh removed (chip gone)");
  const del2 = await req<ReactionResult>(reactionUrl(topicBase, rootId, "laugh"), {
    method: "DELETE",
    token: admin.accessToken,
    orgId,
  });
  assert(del2.status === 200, "repeat DELETE 200");
  const del3 = await req<ReactionResult>(reactionUrl(topicBase, rootId, "check"), {
    method: "DELETE",
    token: member.accessToken,
    orgId,
  });
  assert(
    del3.status === 200 && del3.body.data!.reactions.find((r) => r.type === "check")!.count === 1,
    "DELETE of a reaction the caller never had is a no-op",
  );
  ok("DELETE removes; repeat DELETE and never-had DELETE are idempotent 200");

  // ---- Audit only on real changes ----
  const added = await prisma.auditLog.count({
    where: { orgId, resourceId: rootId, action: "discussion_message.reaction_added" },
  });
  const removed = await prisma.auditLog.count({
    where: { orgId, resourceId: rootId, action: "discussion_message.reaction_removed" },
  });
  assert(added === 8, `root reaction_added audits = 8 (6 admin + 2 member) (got ${added})`);
  assert(removed === 1, `root reaction_removed audits = 1 (got ${removed})`);
  const replyAudit = await prisma.auditLog.findFirst({
    where: { orgId, resourceId: replyId, action: "discussion_message.reaction_added" },
  });
  const replyMeta = (replyAudit?.metadata ?? {}) as Record<string, unknown>;
  assert(
    replyMeta.parentMessageId === rootId && replyMeta.type === "eyes" && replyMeta.discussionId === discussionId,
    "reply audit metadata includes parentMessageId/type/discussionId",
  );
  ok("audit rows only on real state changes (8 added, 1 removed); reply metadata carries parentMessageId");

  // ---- Validation / forged targets / isolation ----
  const badType = await req(reactionUrl(topicBase, rootId, "rocket"), { method: "PUT", token: member.accessToken, orgId });
  assert(badType.status === 400 && badType.body.error?.code === "VALIDATION_ERROR", `unknown type 400 (${badType.status})`);
  const unicode = await req(reactionUrl(topicBase, rootId, encodeURIComponent("👍")), {
    method: "PUT",
    token: member.accessToken,
    orgId,
  });
  assert(unicode.status === 400, `unicode type rejected (${unicode.status})`);
  const ghost = await req(reactionUrl(topicBase, "00000000-0000-4000-8000-000000000000", "heart"), {
    method: "PUT",
    token: member.accessToken,
    orgId,
  });
  assert(
    ghost.status === 404 && ghost.body.error?.code === "DISCUSSION_MESSAGE_NOT_FOUND",
    `forged message 404 (${ghost.status})`,
  );
  const crossTopic = await req(reactionUrl(topicBase, privRootId, "heart"), {
    method: "PUT",
    token: admin.accessToken,
    orgId,
  });
  assert(
    crossTopic.status === 404 && crossTopic.body.error?.code === "DISCUSSION_MESSAGE_NOT_FOUND",
    `message from another topic 404 (${crossTopic.status})`,
  );
  const bPut = await req(reactionUrl(topicBase, rootId, "heart"), { method: "PUT", token: adminB.accessToken, orgId });
  const bDel = await req(reactionUrl(topicBase, rootId, "heart"), { method: "DELETE", token: adminB.accessToken, orgId });
  assert(bPut.status === 403 && bDel.status === 403, `cross-org PUT/DELETE 403 (${bPut.status}/${bDel.status})`);
  ok("stable keys only (unknown/Unicode 400); forged + cross-topic 404; cross-org 403");

  // ---- Private topic (private visibility rules) ----
  const clientPriv = await req(reactionUrl(privBase, privRootId, "heart"), { method: "PUT", token: client.accessToken, orgId });
  const clientPrivDel = await req(reactionUrl(privBase, privRootId, "heart"), {
    method: "DELETE",
    token: client.accessToken,
    orgId,
  });
  assert(
    clientPriv.status === 404 && clientPriv.body.error?.code === "DISCUSSION_NOT_FOUND" && clientPrivDel.status === 404,
    `non-participant PUT/DELETE 404 (${clientPriv.status}/${clientPrivDel.status})`,
  );
  const memberPriv = await req<ReactionResult>(reactionUrl(privBase, privRootId, "heart"), {
    method: "PUT",
    token: member.accessToken,
    orgId,
  });
  assert(memberPriv.status === 200, `participant PUT 200 (${memberPriv.status})`);
  const adminPriv = await req<ReactionResult>(reactionUrl(privBase, privRootId, "heart"), {
    method: "PUT",
    token: admin.accessToken,
    orgId,
  });
  assert(
    adminPriv.status === 200 && summary(adminPriv.body.data!.reactions) === "heart:2:me",
    `admin bypass PUT (${adminPriv.status} ${summary(adminPriv.body.data?.reactions ?? [])})`,
  );
  const clientPrivList = await req(`${privBase}/messages`, { token: client.accessToken, orgId });
  assert(clientPrivList.status === 404, "non-participant cannot read private reactions");
  ok("private topic: participant + admin react; non-participant 404 for PUT/DELETE/read");

  // ---- No updatedAt bump, no stream/SSE/notification side effects ----
  const topicAfter = await prisma.discussion.findUniqueOrThrow({ where: { id: discussionId } });
  const privAfter = await prisma.discussion.findUniqueOrThrow({ where: { id: privId } });
  const rootAfter = await prisma.discussionMessage.findUniqueOrThrow({ where: { id: rootId } });
  assert(topicAfter.updatedAt.getTime() === topicBefore.updatedAt.getTime(), "public Discussion.updatedAt unchanged");
  assert(privAfter.updatedAt.getTime() === privBefore.updatedAt.getTime(), "private Discussion.updatedAt unchanged");
  assert(rootAfter.updatedAt.getTime() === rootBefore.updatedAt.getTime(), "message updatedAt unchanged");
  assert(rootAfter.editedAt?.getTime() === rootBefore.editedAt?.getTime(), "message editedAt unchanged");
  ok("reactions do not change Discussion.updatedAt or message updatedAt/editedAt");

  await sleep(1000);
  const streamEntries = await redis.xRange("pm.events", streamStart, "+");
  const ours = streamEntries.filter((e) => {
    if (e.id === streamStart) return false;
    const raw = e.message.data ?? "";
    return raw.includes(discussionId) || raw.includes(privId) || raw.includes("reaction");
  });
  assert(ours.length === 0, `no pm.events entries for reaction phase (got ${ours.length})`);
  const sseOurs = sse.events.slice(sseBaseline).filter((e) => {
    const d = e.payload?.discussionId;
    return d === discussionId || d === privId || (e.name ?? "").includes("reaction");
  });
  assert(sseOurs.length === 0, `no SSE events for reactions (got ${sseOurs.length})`);
  const notifs = await prisma.notification.count({
    where: {
      orgId,
      createdAt: { gte: t0 },
      OR: [
        { payload: { path: ["discussionId"], equals: discussionId } },
        { payload: { path: ["discussionId"], equals: privId } },
      ],
    },
  });
  assert(notifs === 0, `no notifications from reactions (got ${notifs})`);
  ok("no Redis stream entries, no SSE events, no notifications from reactions");

  // ---- EXPLAIN on the summary queries (real IDs) ----
  const explainIds = [rootId, replyId];
  const groupSql = `SELECT message_id, type, COUNT(*) FROM discussion_message_reactions
    WHERE org_id = $1::uuid AND discussion_id = $2::uuid AND message_id = ANY($3::uuid[])
    GROUP BY message_id, type`;
  const mineSql = `SELECT message_id, type FROM discussion_message_reactions
    WHERE org_id = $1::uuid AND discussion_id = $2::uuid AND message_id = ANY($3::uuid[]) AND user_id = $4::uuid`;
  const printPlan = (label: string, rows: { "QUERY PLAN": string }[]) => {
    console.log(`--- ${label} ---`);
    for (const row of rows) console.log(row["QUERY PLAN"]);
  };
  printPlan(
    "groupBy (planner default)",
    await prisma.$queryRawUnsafe(`EXPLAIN ANALYZE ${groupSql}`, orgId, discussionId, explainIds),
  );
  printPlan(
    "viewer rows (planner default)",
    await prisma.$queryRawUnsafe(`EXPLAIN ANALYZE ${mineSql}`, orgId, discussionId, explainIds, admin.user.id),
  );
  const forced = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
    const g = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
      `EXPLAIN ANALYZE ${groupSql}`,
      orgId,
      discussionId,
      explainIds,
    );
    const m = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
      `EXPLAIN ANALYZE ${mineSql}`,
      orgId,
      discussionId,
      explainIds,
      admin.user.id,
    );
    return { g, m };
  });
  printPlan("groupBy (enable_seqscan=off)", forced.g);
  printPlan("viewer rows (enable_seqscan=off)", forced.m);
  const plans = [...forced.g, ...forced.m].map((r) => r["QUERY PLAN"]).join("\n");
  assert(/Index|Bitmap/.test(plans), "summary queries can use an index");
  ok("EXPLAIN: reaction summary queries are index-backed (2 queries per page)");

  // ---- Archived / trashed topics block add + remove; reads still work ----
  await req(`${topicBase}/archive`, { method: "POST", token: admin.accessToken, orgId });
  const archPut = await req(reactionUrl(topicBase, rootId, "laugh"), { method: "PUT", token: member.accessToken, orgId });
  const archDel = await req(reactionUrl(topicBase, rootId, "heart"), { method: "DELETE", token: member.accessToken, orgId });
  assert(
    archPut.status === 409 && archPut.body.error?.code === "DISCUSSION_ARCHIVED" && archDel.status === 409,
    `archived PUT/DELETE 409 (${archPut.status}/${archDel.status})`,
  );
  const archList = await req<{ messages: Msg[] }>(`${topicBase}/messages`, { token: member.accessToken, orgId });
  assert(
    archList.status === 200 &&
      archList.body.data!.messages.find((m) => m.id === rootId)!.reactions.some((r) => r.type === "heart"),
    "archived reactions still readable",
  );
  await req(`${topicBase}/unarchive`, { method: "POST", token: admin.accessToken, orgId });
  await req(`${topicBase}/trash`, { method: "POST", token: admin.accessToken, orgId });
  const trashPut = await req(reactionUrl(topicBase, rootId, "laugh"), { method: "PUT", token: admin.accessToken, orgId });
  const trashDel = await req(reactionUrl(topicBase, rootId, "heart"), { method: "DELETE", token: admin.accessToken, orgId });
  assert(
    trashPut.status === 409 && trashPut.body.error?.code === "DISCUSSION_TRASHED" && trashDel.status === 409,
    `trashed PUT/DELETE 409 (${trashPut.status}/${trashDel.status})`,
  );
  await req(`${topicBase}/restore`, { method: "POST", token: admin.accessToken, orgId });
  const heartRows = await prisma.discussionMessageReaction.count({ where: { messageId: rootId, type: "heart" } });
  assert(heartRows === 2, `blocked DELETEs left state intact (heart rows ${heartRows})`);
  ok("archived + trashed: PUT/DELETE 409, reactions readable and unchanged");

  // ---- Parent delete cascades reply + all reactions ----
  const beforeCascade = await prisma.discussionMessageReaction.count({
    where: { messageId: { in: [rootId, replyId] } },
  });
  assert(beforeCascade > 0, "reactions exist before cascade");
  const delRoot = await req(`${topicBase}/messages/${rootId}`, { method: "DELETE", token: admin.accessToken, orgId });
  assert(delRoot.status === 200, `delete root ${delRoot.status}`);
  const afterCascade = await prisma.discussionMessageReaction.count({
    where: { messageId: { in: [rootId, replyId] } },
  });
  assert(afterCascade === 0, `parent delete cascades reply + reactions (left ${afterCascade})`);
  ok(`parent delete removed reply and ${beforeCascade} reaction rows`);

  sse.close();
  await redis.quit();
  console.log("\n========== SUMMARY ==========");
  console.log(`All reaction runtime checks passed (${passed} groups).`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
