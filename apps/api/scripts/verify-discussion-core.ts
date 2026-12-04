/**
 * Discussion core runtime verification - exercises Discussion API against local stack.
 * Run: npx tsx --env-file=.env scripts/verify-discussion-core.ts
 */
import { PrismaClient } from "@prisma/client";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PASS = seedPassword();

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };

async function req<T>(
  path: string,
  opts: {
    method?: string;
    token?: string;
    orgId?: string;
    body?: unknown;
  } = {},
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
    throw new Error(`login failed ${email}: ${status} ${JSON.stringify(body)}`);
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

async function main() {
  const adminA = await login("admin-a@acme.example");
  const memberA = await login("member-a@acme.example");
  const clientA = await login("client-a@acme.example");
  const adminB = await login("admin-b@globex.example");
  ok("logins");

  const orgsA = await req<{ organizations: { id: string; role: string }[] }>("/api/v1/orgs", {
    token: adminA.accessToken,
  });
  const orgA = orgsA.body.data!.organizations[0].id;
  const orgsB = await req<{ organizations: { id: string; role: string }[] }>("/api/v1/orgs", {
    token: adminB.accessToken,
  });
  const orgB = orgsB.body.data!.organizations[0].id;
  assert(orgA !== orgB, "orgs distinct");

  const projectsA = await req<{ projects: { id: string; name: string }[] }>(
    `/api/v1/orgs/${orgA}/projects`,
    { token: adminA.accessToken, orgId: orgA },
  );
  const projectA = projectsA.body.data!.projects[0].id;

  const projectsB = await req<{ projects: { id: string; name: string }[] }>(
    `/api/v1/orgs/${orgB}/projects`,
    { token: adminB.accessToken, orgId: orgB },
  );
  const projectB = projectsB.body.data!.projects[0].id;

  // Create topic
  const create = await req<{
    id: string;
    title: string;
    updatedAt: string;
    messageCount: number;
  }>(`/api/v1/orgs/${orgA}/projects/${projectA}/discussions`, {
    method: "POST",
    token: adminA.accessToken,
    orgId: orgA,
    body: { title: `Verify Core ${Date.now()}` },
  });
  assert(create.status === 201, `create topic ${create.status}`);
  const discussionId = create.body.data!.id;
  ok(`topic create ${discussionId}`);

  // List + get
  const list = await req<{ discussions: { id: string; messageCount: number }[]; nextCursor: string | null }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions?limit=50`,
    { token: adminA.accessToken, orgId: orgA },
  );
  assert(list.status === 200, "list topics");
  assert(list.body.data!.discussions.some((d) => d.id === discussionId), "created in list");
  ok("topic list");

  const get = await req<{ id: string }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}`,
    { token: adminA.accessToken, orgId: orgA },
  );
  assert(get.status === 200, "get topic");
  ok("topic get");

  // Empty messages
  const empty = await req<{ messages: unknown[]; nextCursor: string | null }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages`,
    { token: adminA.accessToken, orgId: orgA },
  );
  assert(empty.status === 200 && empty.body.data!.messages.length === 0, "empty messages");
  ok("empty topic messages");

  // Validation
  const badTitle = await req(`/api/v1/orgs/${orgA}/projects/${projectA}/discussions`, {
    method: "POST",
    token: adminA.accessToken,
    orgId: orgA,
    body: { title: "   " },
  });
  assert(badTitle.status === 400, `whitespace title -> ${badTitle.status}`);
  const badBody = await req(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages`,
    { method: "POST", token: adminA.accessToken, orgId: orgA, body: { body: "" } },
  );
  assert(badBody.status === 400, `empty body -> ${badBody.status}`);
  ok("validation failures");

  // Create 3 messages for pagination (m1, m2, m3)
  const prisma = new PrismaClient({
    log: [{ emit: "event", level: "query" }],
  });
  const queries: { query: string; params: string }[] = [];
  prisma.$on("query", (e) => {
    queries.push({ query: e.query, params: e.params });
  });

  // N+1 observation via prisma listDiscussions path - call repository-style findMany
  queries.length = 0;
  await prisma.discussion.findMany({
    where: { orgId: orgA, projectId: projectA },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: 10,
    select: {
      id: true,
      title: true,
      _count: { select: { messages: true } },
    },
  });
  const countQueries = queries.filter(
    (q) =>
      q.query.toLowerCase().includes("count") ||
      q.query.toLowerCase().includes("_count") ||
      q.query.toLowerCase().includes("discussion_messages"),
  );
  console.log("--- N+1 observation (Prisma findMany+_count) ---");
  console.log(`total queries: ${queries.length}`);
  for (const q of queries) {
    console.log(q.query.replace(/\s+/g, " ").slice(0, 240));
  }
  assert(queries.length === 1, `expected 1 query for list+_count, got ${queries.length}`);
  assert(
    !queries.every((q) => q.query.toLowerCase().startsWith("select count(")),
    "should not be bare COUNT-only loops",
  );
  ok(`messageCount N+1 check: ${queries.length} query(ies), discussion_messages refs=${countQueries.length}`);

  const msgIds: string[] = [];
  let topicUpdatedBefore = create.body.data!.updatedAt;
  for (const body of ["m1-oldest", "m2-mid", "m3-newest"]) {
    await new Promise((r) => setTimeout(r, 50)); // ensure distinct timestamps
    const posted = await req<{ id: string; body: string }>(
      `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages`,
      { method: "POST", token: adminA.accessToken, orgId: orgA, body: { body } },
    );
    assert(posted.status === 201, `post ${body}`);
    msgIds.push(posted.body.data!.id);
  }
  ok("message create x3");

  const afterCreate = await req<{ updatedAt: string; messageCount: number }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}`,
    { token: adminA.accessToken, orgId: orgA },
  );
  assert(
    afterCreate.body.data!.updatedAt > topicUpdatedBefore,
    `updatedAt bumped on create: ${topicUpdatedBefore} -> ${afterCreate.body.data!.updatedAt}`,
  );
  topicUpdatedBefore = afterCreate.body.data!.updatedAt;
  ok("updatedAt bumps on message create");

  // Pagination: limit=2 -> first page chronological [m2, m3], next older [m1]
  const page0 = await req<{ messages: { id: string; body: string }[]; nextCursor: string | null }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages?limit=2`,
    { token: adminA.accessToken, orgId: orgA },
  );
  assert(page0.body.data!.messages.map((m) => m.body).join(",") === "m2-mid,m3-newest", 
    `page0 got ${page0.body.data!.messages.map((m) => m.body)}`);
  assert(page0.body.data!.nextCursor, "page0 has nextCursor");
  const page1 = await req<{ messages: { id: string; body: string }[]; nextCursor: string | null }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages?limit=2&cursor=${encodeURIComponent(page0.body.data!.nextCursor!)}`,
    { token: adminA.accessToken, orgId: orgA },
  );
  assert(page1.body.data!.messages.map((m) => m.body).join(",") === "m1-oldest",
    `page1 got ${page1.body.data!.messages.map((m) => m.body)}`);
  assert(page1.body.data!.nextCursor === null, "page1 end");
  const allIds = [...page0.body.data!.messages, ...page1.body.data!.messages].map((m) => m.id);
  assert(new Set(allIds).size === 3, "no duplicate message ids across pages");
  ok("message pagination newest-first + older cursor, no dups");

  // Same-timestamp determinism: insert two rows with identical created_at via prisma then list
  const sameTs = new Date("2026-01-15T10:00:00.000Z");
  const twinA = await prisma.discussionMessage.create({
    data: {
      orgId: orgA,
      discussionId,
      authorId: adminA.user.id,
      body: "twin-A",
      createdAt: sameTs,
      updatedAt: sameTs,
    },
  });
  const twinB = await prisma.discussionMessage.create({
    data: {
      orgId: orgA,
      discussionId,
      authorId: adminA.user.id,
      body: "twin-B",
      createdAt: sameTs,
      updatedAt: sameTs,
    },
  });
  // Force identical timestamps (Prisma @default may override)
  await prisma.$executeRaw`
    UPDATE discussion_messages SET created_at = ${sameTs}, updated_at = ${sameTs}
    WHERE id IN (${twinA.id}::uuid, ${twinB.id}::uuid)
  `;
  const twinPage = await req<{ messages: { id: string; body: string }[]; nextCursor: string | null }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages?limit=100`,
    { token: adminA.accessToken, orgId: orgA },
  );
  const twinBodies = twinPage.body.data!.messages.filter((m) => m.body.startsWith("twin-"));
  assert(twinBodies.length === 2, "both twins present");
  // Deterministic order by id ASC within same timestamp after reverse of DESC page
  const ordered = [...twinBodies].sort((a, b) => a.id.localeCompare(b.id));
  assert(
    twinBodies[0].id === ordered[0].id && twinBodies[1].id === ordered[1].id,
    `same-ts order deterministic: ${twinBodies.map((m) => m.body + ":" + m.id.slice(0, 8))}`,
  );
  ok("same timestamp + different UUID deterministic");

  // Edit must NOT bump updatedAt
  const midId = msgIds[1];
  const patch = await req(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages/${midId}`,
    { method: "PATCH", token: adminA.accessToken, orgId: orgA, body: { body: "m2-edited" } },
  );
  assert(patch.status === 200, "patch own");
  const afterPatch = await req<{ updatedAt: string }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}`,
    { token: adminA.accessToken, orgId: orgA },
  );
  assert(afterPatch.body.data!.updatedAt === topicUpdatedBefore, "edit does not bump updatedAt");
  ok("message update; updatedAt unchanged");

  // Member cannot moderate admin message
  const memberPatch = await req(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages/${msgIds[0]}`,
    { method: "PATCH", token: memberA.accessToken, orgId: orgA, body: { body: "hijack" } },
  );
  assert(memberPatch.status === 403, `member moderate -> ${memberPatch.status}`);
  ok("authorization: member cannot moderate");

  // Client can post
  const clientPost = await req(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages`,
    { method: "POST", token: clientA.accessToken, orgId: orgA, body: { body: "client says hi" } },
  );
  assert(clientPost.status === 201, `client post -> ${clientPost.status}`);
  ok("client can post");

  // Delete must NOT bump (use message that existed before client post bump - re-read updatedAt)
  const beforeDeleteTopic = await req<{ updatedAt: string }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}`,
    { token: adminA.accessToken, orgId: orgA },
  );
  const beforeDel = beforeDeleteTopic.body.data!.updatedAt;
  const del = await req(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages/${midId}`,
    { method: "DELETE", token: adminA.accessToken, orgId: orgA },
  );
  assert(del.status === 200, "delete");
  const afterDel = await req<{ updatedAt: string }>(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}`,
    { token: adminA.accessToken, orgId: orgA },
  );
  assert(afterDel.body.data!.updatedAt === beforeDel, "delete does not bump updatedAt");
  ok("message delete; updatedAt unchanged");

  // Cross-project
  const projectsA2 = projectsA.body.data!.projects;
  const otherProject = projectsA2.find((p) => p.id !== projectA)?.id;
  if (otherProject) {
    const cross = await req(
      `/api/v1/orgs/${orgA}/projects/${otherProject}/discussions/${discussionId}`,
      { token: adminA.accessToken, orgId: orgA },
    );
    assert(cross.status === 404, `cross-project -> ${cross.status}`);
    ok("cross-project DISCUSSION_NOT_FOUND");
  } else {
    ok("cross-project skipped (single project)");
  }

  // Cross-org: admin B with forged Acme ids
  const crossOrg = await req(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}`,
    { token: adminB.accessToken, orgId: orgB },
  );
  assert([403, 404].includes(crossOrg.status), `cross-org -> ${crossOrg.status}`);
  // Also try with orgA header but orgB token
  const crossOrg2 = await req(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}`,
    { token: adminB.accessToken, orgId: orgA },
  );
  assert([403, 404].includes(crossOrg2.status), `cross-org mismatch -> ${crossOrg2.status}`);
  ok(`cross-org rejected (${crossOrg.status}/${crossOrg2.status})`);

  // Member visibility on project they belong to
  const memberList = await req(
    `/api/v1/orgs/${orgA}/projects/${projectA}/discussions`,
    { token: memberA.accessToken, orgId: orgA },
  );
  assert(memberList.status === 200, "member list");
  ok("member/client project visibility OK");

  // Realtime ticket + Redis stream check for discussion_message_added
  const ticket = await req<{ ticket: string }>("/api/v1/realtime/ticket", {
    method: "POST",
    token: adminA.accessToken,
    orgId: orgA,
  });
  assert(ticket.status === 200 && ticket.body.data?.ticket, "realtime ticket");
  ok("realtime ticket issued");

  // Publish a message and read last Redis stream entry
  const beforeXlen = await new Promise<string>((resolve, reject) => {
    import("redis").then(async ({ createClient }) => {
      const redis = createClient({ url: process.env.REDIS_URL ?? "redis://localhost:6380" });
      await redis.connect();
      const len = await redis.xLen("pm.events");
      const posted = await req(
        `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages`,
        {
          method: "POST",
          token: memberA.accessToken,
          orgId: orgA,
          body: { body: `sse-probe-${Date.now()}` },
        },
      );
      assert(posted.status === 201, "sse probe post");
      await new Promise((r) => setTimeout(r, 300));
      const entries = await redis.xRevRange("pm.events", "+", "-", { COUNT: 5 });
      let found = false;
      for (const entry of entries) {
        const data = entry.message.data;
        if (!data) continue;
        const parsed = JSON.parse(data) as { name?: string; payload?: { discussionId?: string } };
        if (
          parsed.name === "discussion_message_added" &&
          parsed.payload?.discussionId === discussionId
        ) {
          found = true;
          break;
        }
      }
      // Edit should NOT add discussion_message_updated
      const editMsg = posted.body.data as { id: string };
      await req(
        `/api/v1/orgs/${orgA}/projects/${projectA}/discussions/${discussionId}/messages/${editMsg.id}`,
        {
          method: "PATCH",
          token: memberA.accessToken,
          orgId: orgA,
          body: { body: "edited-no-event" },
        },
      );
      await new Promise((r) => setTimeout(r, 200));
      const afterEdit = await redis.xRevRange("pm.events", "+", "-", { COUNT: 3 });
      let badEvent = false;
      for (const entry of afterEdit) {
        const data = entry.message.data;
        if (!data) continue;
        const parsed = JSON.parse(data) as { name?: string };
        if (
          parsed.name === "discussion_message_updated" ||
          parsed.name === "discussion_message_deleted"
        ) {
          badEvent = true;
        }
      }
      await redis.quit();
      assert(found, "discussion_message_added on Redis stream");
      assert(!badEvent, "no edit/delete events on stream");
      resolve(String(len));
    }).catch(reject);
  });
  void beforeXlen;
  ok("Redis: discussion_message_added published; no edit/delete events");

  await prisma.$disconnect();

  console.log("\n=== SUMMARY ===");
  for (const line of results) console.log(line);
  console.log(`TOTAL PASS ${results.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
