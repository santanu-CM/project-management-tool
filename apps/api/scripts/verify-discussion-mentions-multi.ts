/**
 * Multi-recipient mention fan-out verification.
 * Run: npx tsx --env-file=.env scripts/verify-discussion-mentions-multi.ts
 */
import { PrismaClient } from "@prisma/client";
import { seedPassword } from "./seed-password.js";

const API = "http://127.0.0.1:3000";
const EVENTS = "http://127.0.0.1:8083";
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

async function login(email: string) {
  const { status, body } = await req<{ accessToken: string; user: { id: string; email: string } }>(
    "/api/v1/auth/login",
    { method: "POST", body: { email, password: PASS } },
  );
  if (status !== 200 || !body.data) throw new Error(`login ${email}`);
  return body.data;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
}

async function openSse(ticket: string, label: string) {
  const ac = new AbortController();
  const events: { name?: string; payload?: { recipientUserId?: string; messageId?: string } }[] =
    [];
  const done = fetch(`${EVENTS}/events?ticket=${encodeURIComponent(ticket)}`, {
    signal: ac.signal,
    headers: { Accept: "text/event-stream" },
  }).then(async (res) => {
    assert(res.status === 200, `${label} sse status`);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { done: eof, value } = await reader.read();
      if (eof) break;
      buf += dec.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() ?? "";
      for (const part of parts) {
        const line = part.split("\n").find((l) => l.startsWith("data:"));
        if (!line) continue;
        try {
          events.push(JSON.parse(line.slice(5).trim()));
        } catch {
          /* ignore */
        }
      }
    }
  });
  return { ac, events, done };
}

async function main() {
  const prisma = new PrismaClient();
  const admin = await login("admin-a@acme.example");
  const member = await login("member-a@acme.example");
  const client = await login("client-a@acme.example");

  const orgs = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", {
    token: admin.accessToken,
  });
  const orgId = orgs.body.data!.organizations[0].id;
  const projects = await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgId}/projects`, {
    token: admin.accessToken,
    orgId,
  });
  const projectId = projects.body.data!.projects[0].id;

  const memberTicket = (
    await req<{ ticket: string }>("/api/v1/realtime/ticket", {
      method: "POST",
      token: member.accessToken,
      orgId,
    })
  ).body.data!.ticket;
  const clientTicket = (
    await req<{ ticket: string }>("/api/v1/realtime/ticket", {
      method: "POST",
      token: client.accessToken,
      orgId,
    })
  ).body.data!.ticket;

  const memberSse = await openSse(memberTicket, "member");
  const clientSse = await openSse(clientTicket, "client");
  await new Promise((r) => setTimeout(r, 800));

  const topic = await req<{ id: string }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId,
      body: { title: `Mentions Multi ${Date.now()}` },
    },
  );
  const discussionId = topic.body.data!.id;

  const before = Date.now();
  const posted = await req<{ id: string }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId,
      body: {
        body: "Hey @Member @Client @Member",
        mentionUserIds: [
          member.user.id,
          client.user.id,
          member.user.id,
          admin.user.id,
          client.user.id,
        ],
      },
    },
  );
  assert(posted.status === 201, "post");
  const messageId = posted.body.data!.id;

  await Promise.race([
    Promise.all([
      (async () => {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (
            memberSse.events.some(
              (e) =>
                e.name === "discussion_notify" &&
                e.payload?.recipientUserId === member.user.id &&
                e.payload?.messageId === messageId,
            ) &&
            clientSse.events.some(
              (e) =>
                e.name === "discussion_notify" &&
                e.payload?.recipientUserId === client.user.id &&
                e.payload?.messageId === messageId,
            )
          ) {
            return;
          }
          await new Promise((r) => setTimeout(r, 200));
        }
      })(),
    ]),
    new Promise((r) => setTimeout(r, 9000)),
  ]);
  memberSse.ac.abort();
  clientSse.ac.abort();
  await Promise.all([memberSse.done.catch(() => undefined), clientSse.done.catch(() => undefined)]);

  const rows = await prisma.notification.findMany({
    where: {
      orgId,
      type: "mention",
      createdAt: { gte: new Date(before - 1000) },
    },
  });
  const forMessage = rows.filter((r) => {
    const p = r.payload as { messageId?: string };
    return p.messageId === messageId;
  });

  assert(forMessage.length === 2, `expected 2 notification rows, got ${forMessage.length}`);
  const userIds = forMessage.map((r) => r.userId).sort();
  assert(
    userIds[0] === client.user.id || userIds[1] === client.user.id,
    "client notified",
  );
  assert(
    userIds.includes(member.user.id) && userIds.includes(client.user.id),
    "member+client notified",
  );
  assert(!userIds.includes(admin.user.id), "author not notified");

  const memberNotify = memberSse.events.filter(
    (e) => e.name === "discussion_notify" && e.payload?.messageId === messageId,
  );
  const clientNotify = clientSse.events.filter(
    (e) => e.name === "discussion_notify" && e.payload?.messageId === messageId,
  );
  assert(memberNotify.length === 1, `member SSE count ${memberNotify.length}`);
  assert(clientNotify.length === 1, `client SSE count ${clientNotify.length}`);
  assert(
    memberNotify[0]!.payload!.recipientUserId === member.user.id,
    "member payload recipient",
  );
  assert(
    clientNotify[0]!.payload!.recipientUserId === client.user.id,
    "client payload recipient",
  );
  assert(
    !memberSse.events.some(
      (e) =>
        e.name === "discussion_notify" &&
        e.payload?.messageId === messageId &&
        e.payload?.recipientUserId === client.user.id,
    ),
    "member must not receive client's personal notify",
  );
  assert(
    !clientSse.events.some(
      (e) =>
        e.name === "discussion_notify" &&
        e.payload?.messageId === messageId &&
        e.payload?.recipientUserId === member.user.id,
    ),
    "client must not receive member's personal notify",
  );

  console.log("PASS: exactly 2 notification rows (member+client), author excluded");
  console.log("PASS: duplicate mentionUserIds collapsed");
  console.log("PASS: one discussion_notify SSE per recipient; isolation held");
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  process.exit(1);
});
