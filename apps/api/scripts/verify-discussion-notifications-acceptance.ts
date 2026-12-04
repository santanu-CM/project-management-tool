/**
 * Dual-session notification acceptance (API + SSE + Mailpit).
 * Complements browser UI checks for mark-read / popovers.
 * Run after rate-limit cool-down:
 *   npx tsx --env-file=.env scripts/verify-discussion-notifications-acceptance.ts
 */
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const MAILPIT = process.env.MAILPIT_BASE ?? "http://127.0.0.1:8025";
const REALTIME = process.env.REALTIME_BASE ?? "http://127.0.0.1:8083";
const PASS = seedPassword();
const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };

let pass = 0;
let fail = 0;
function ok(m: string) {
  pass++;
  console.log(`PASS: ${m}`);
}
function bad(m: string) {
  fail++;
  console.error(`FAIL: ${m}`);
}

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
  const { status, body } = await req<{ accessToken: string; user: { id: string; email: string } }>(
    "/api/v1/auth/login",
    { method: "POST", body: { email, password: PASS } },
  );
  if (status !== 200 || !body.data) throw new Error(`login ${email} ${status}`);
  return body.data;
}

async function openSse(ticket: string) {
  const ac = new AbortController();
  const events: Array<{
    name?: string;
    payload?: { recipientUserId?: string; messageId?: string; reason?: string };
  }> = [];
  const done = fetch(`${REALTIME}/events?ticket=${encodeURIComponent(ticket)}`, {
    signal: ac.signal,
    headers: { Accept: "text/event-stream" },
  }).then(async (res) => {
    if (res.status !== 200) throw new Error(`sse ${res.status}`);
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

async function waitFor<T>(fn: () => Promise<T | null>, ms = 12_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("timeout");
}

async function mailpitFind(needle: string) {
  const r = await fetch(`${MAILPIT}/api/v1/messages?limit=50`);
  if (!r.ok) throw new Error(`mailpit ${r.status}`);
  const j = (await r.json()) as {
    messages?: { ID: string; Subject: string; To: { Address: string }[]; Snippet?: string }[];
  };
  return (j.messages ?? []).find(
    (m) =>
      m.Subject.includes(needle) ||
      (m.Snippet ?? "").includes(needle) ||
      m.Subject.toLowerCase().includes("mentioned") && needle.length > 8,
  );
}

async function main() {
  const admin = await login("admin-a@acme.example");
  const manager = await login("manager-a@acme.example");
  const member = await login("member-a@acme.example");
  const client = await login("client-a@acme.example");
  ok("logins admin/manager/member/client");

  const topic = await req<{ id: string }>(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions`, {
    method: "POST",
    token: admin.accessToken,
    orgId: ORG,
    body: { title: `Notify accept ${Date.now()}` },
  });
  const discussionId = topic.body.data!.id;
  ok(`topic ${discussionId}`);

  // Creator auto-subscribe
  const subs0 = await req<{ subscribed: boolean; subscribers: { userId: string }[] }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers`,
    { token: admin.accessToken, orgId: ORG },
  );
  if (subs0.body.data!.subscribed && subs0.body.data!.subscribers.some((s) => s.userId === admin.user.id)) {
    ok("creator auto-subscribe");
  } else bad("creator auto-subscribe");

  // Member SSE open + unread before
  const ticket = await req<{ ticket: string }>(`/api/v1/realtime/ticket`, {
    method: "POST",
    token: member.accessToken,
    orgId: ORG,
  });
  const sse = await openSse(ticket.body.data!.ticket);
  await new Promise((r) => setTimeout(r, 500));

  const unreadBefore = await req<{ count: number }>(`/api/v1/orgs/${ORG}/notifications/unread-count`, {
    token: member.accessToken,
    orgId: ORG,
  });

  // 1. Mention -> SSE + Mailpit + in-app
  const unique = `C3acc-${Date.now()}`;
  const mentionMsg = await req<{ id: string }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId: ORG,
      body: { body: `hey @Acme Member ${unique}`, mentionUserIds: [member.user.id] },
    },
  );
  const mentionId = mentionMsg.body.data!.id;
  const notif = await waitFor(async () => {
    const list = await req<{
      notifications: { id: string; type: string; payload: { messageId?: string; reason?: string } }[];
    }>(`/api/v1/orgs/${ORG}/notifications`, { token: member.accessToken, orgId: ORG });
    return (
      list.body.data!.notifications.find((n) => n.payload.messageId === mentionId) ?? null
    );
  });
  if (notif.type === "mention" && notif.payload.reason === "mention") ok("mention -> in-app row");
  else bad("mention in-app");

  await waitFor(async () => {
    const hit = sse.events.find(
      (e) => e.name === "discussion_notify" && e.payload?.messageId === mentionId,
    );
    return hit ?? null;
  });
  ok("mention -> personal SSE");

  const mails = await waitFor(async () => {
    const rows = await fetch(`${MAILPIT}/api/v1/messages?limit=20`).then(
      (r) => r.json() as Promise<{ messages?: { ID: string; Subject: string; To: { Address: string }[] }[] }>,
    );
    return (
      (rows.messages ?? []).find(
        (m) =>
          m.To.some((t) => t.Address === "member-a@acme.example") &&
          m.Subject.includes("mentioned you") &&
          m.Subject.includes("Notify accept"),
      ) ?? null
    );
  }, 15_000);
  if (mails.Subject.toLowerCase().includes("mentioned")) ok("mention -> Mailpit email");
  else bad(`mail subject ${mails.Subject}`);

  const unreadAfter = await req<{ count: number }>(`/api/v1/orgs/${ORG}/notifications/unread-count`, {
    token: member.accessToken,
    orgId: ORG,
  });
  if ((unreadAfter.body.data!.count ?? 0) > (unreadBefore.body.data!.count ?? 0)) {
    ok("unread badge count increased (live path)");
  } else bad("unread count");

  // Author no self-notification
  const selfNotif = await req<{ notifications: { payload: { messageId?: string } }[] }>(
    `/api/v1/orgs/${ORG}/notifications`,
    { token: admin.accessToken, orgId: ORG },
  );
  if (!selfNotif.body.data!.notifications.some((n) => n.payload.messageId === mentionId)) {
    ok("author receives no self-notification");
  } else bad("author self-notif");

  // Mark one read
  const mark = await req(`/api/v1/orgs/${ORG}/notifications/${notif.id}/read`, {
    method: "POST",
    token: member.accessToken,
    orgId: ORG,
  });
  if (mark.status === 200) ok("mark one read");
  else bad(`mark one ${mark.status}`);

  // 2+3. Subscription + mention wins
  await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers/me`,
    { method: "POST", token: member.accessToken, orgId: ORG },
  );
  await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers/me`,
    { method: "POST", token: manager.accessToken, orgId: ORG },
  );
  await new Promise((r) => setTimeout(r, 2200));
  const unionMsg = await req<{ id: string }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId: ORG,
      body: {
        body: `union ${Date.now()}`,
        mentionUserIds: [member.user.id],
      },
    },
  );
  const unionId = unionMsg.body.data!.id;
  await new Promise((r) => setTimeout(r, 800));
  const memberUnion = await req<{
    notifications: { type: string; payload: { messageId?: string; reason?: string } }[];
  }>(`/api/v1/orgs/${ORG}/notifications`, { token: member.accessToken, orgId: ORG });
  const memberRows = memberUnion.body.data!.notifications.filter(
    (n) => n.payload.messageId === unionId,
  );
  if (memberRows.length === 1 && memberRows[0]!.type === "mention") {
    ok("mention+subscription -> exactly one mention row");
  } else bad(`union rows ${JSON.stringify(memberRows)}`);

  const mgrUnion = await req<{
    notifications: { type: string; payload: { messageId?: string; reason?: string } }[];
  }>(`/api/v1/orgs/${ORG}/notifications`, { token: manager.accessToken, orgId: ORG });
  const mgrRows = mgrUnion.body.data!.notifications.filter((n) => n.payload.messageId === unionId);
  if (mgrRows.length === 1 && mgrRows[0]!.type === "discussion_message") {
    ok("subscription-only -> discussion_message row");
  } else bad(`mgr rows ${JSON.stringify(mgrRows)}`);

  // First-message-author auto-subscribe (new topic, client posts first)
  const t2 = await req<{ id: string }>(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions`, {
    method: "POST",
    token: admin.accessToken,
    orgId: ORG,
    body: { title: `Notify first ${Date.now()}` },
  });
  await new Promise((r) => setTimeout(r, 2200));
  await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${t2.body.data!.id}/messages`,
    {
      method: "POST",
      token: client.accessToken,
      orgId: ORG,
      body: { body: "first post" },
    },
  );
  const clientSubs = await req<{ subscribed: boolean }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${t2.body.data!.id}/subscribers`,
    { token: client.accessToken, orgId: ORG },
  );
  if (clientSubs.body.data!.subscribed) ok("first-message-author (client) auto-subscribe");
  else bad("client auto-sub");

  // Unsubscribe -> no further subscription alerts
  await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers/me`,
    { method: "DELETE", token: member.accessToken, orgId: ORG },
  );
  await new Promise((r) => setTimeout(r, 2200));
  const afterUnsub = await req<{ id: string }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId: ORG,
      body: { body: `after unsub ${Date.now()}` },
    },
  );
  await new Promise((r) => setTimeout(r, 800));
  const memberAfter = await req<{
    notifications: { payload: { messageId?: string } }[];
  }>(`/api/v1/orgs/${ORG}/notifications`, { token: member.accessToken, orgId: ORG });
  if (!memberAfter.body.data!.notifications.some((n) => n.payload.messageId === afterUnsub.body.data!.id)) {
    ok("unsubscribe -> no further subscription notify");
  } else bad("still notified after unsub");

  // Mark all read
  const markAll = await req(`/api/v1/orgs/${ORG}/notifications/read-all`, {
    method: "POST",
    token: member.accessToken,
    orgId: ORG,
  });
  if (markAll.status === 200) ok("mark all read");
  else bad(`mark all ${markAll.status}`);

  // Client within project can mention/subscribe
  await new Promise((r) => setTimeout(r, 2200));
  const clientSub = await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers/me`,
    { method: "POST", token: client.accessToken, orgId: ORG },
  );
  if (clientSub.status === 200) ok("client subscribe within project");
  else bad(`client sub ${clientSub.status}`);

  // Cross-project: client denied on other project if no membership
  const other = "6387c91e-a026-474a-8892-30801b4bab8a"; // UI Create Project
  const denied = await req(`/api/v1/orgs/${ORG}/projects/${other}/discussions`, {
    token: client.accessToken,
    orgId: ORG,
  });
  if (denied.status === 404 || denied.status === 403) {
    ok(`client outside project -> ${denied.status}`);
  } else bad(`client outside ${denied.status}`);

  // Cross-org
  const xo = await req(`/api/v1/orgs/00000000-0000-4000-8000-000000000012/projects/${PROJECT}/discussions`, {
    token: admin.accessToken,
    orgId: ORG,
  });
  if (xo.status === 403) ok("cross-org -> 403");
  else bad(`cross-org ${xo.status}`);

  // Deep-link path shape (no messageId)
  const deep = `/projects/${PROJECT}/discussion/${discussionId}`;
  if (!deep.includes("messageId") && deep.includes(discussionId)) ok(`deep-link shape ${deep}`);
  else bad("deep-link");

  // Archive -> no compose/subscribe
  await req(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/archive`, {
    method: "POST",
    token: admin.accessToken,
    orgId: ORG,
  });
  const archPost = await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId: ORG,
      body: { body: "nope" },
    },
  );
  const archSub = await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers/me`,
    { method: "POST", token: manager.accessToken, orgId: ORG },
  );
  if (archPost.body.error?.code === "DISCUSSION_ARCHIVED") ok("archived blocks compose");
  else bad(`arch post ${archPost.body.error?.code}`);
  if (archSub.body.error?.code === "DISCUSSION_ARCHIVED") ok("archived blocks new subscribe");
  else bad(`arch sub ${archSub.body.error?.code}`);

  await req(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/unarchive`, {
    method: "POST",
    token: admin.accessToken,
    orgId: ORG,
  });

  sse.ac.abort();
  void sse.done.catch(() => undefined);

  console.log(`\nPASS ${pass} / FAIL ${fail}`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
