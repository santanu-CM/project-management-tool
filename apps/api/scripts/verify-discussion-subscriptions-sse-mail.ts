/**
 * Subscription email + personal SSE smoke.
 * Binds SSE/mail assertions to this run's unique messageId.
 */
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const MAILPIT = process.env.MAILPIT_BASE ?? "http://127.0.0.1:8025";
const REALTIME = process.env.REALTIME_BASE ?? "http://127.0.0.1:8083";
const PASS = seedPassword();

async function req(path: string, opts: { method?: string; token?: string; orgId?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.orgId) headers["X-Org-Id"] = opts.orgId;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(`${API}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  return { status: r.status, body: await r.json() };
}

async function login(email: string) {
  const { body } = await req("/api/v1/auth/login", { method: "POST", body: { email, password: PASS } });
  return body.data as { accessToken: string; user: { id: string; email: string; name: string } };
}

async function waitMail(to: string, subjectIncludes: string, sinceMs: number) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT}/api/v1/messages`);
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
  throw new Error(`mail timeout ${to} ${subjectIncludes}`);
}

async function main() {
  const admin = await login("admin-a@acme.example");
  const member = await login("member-a@acme.example");
  const orgId = (await req("/api/v1/orgs", { token: admin.accessToken })).body.data.organizations[0].id;
  const projectId = (await req(`/api/v1/orgs/${orgId}/projects`, { token: admin.accessToken, orgId })).body.data
    .projects[0].id;
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
  const runId = Date.now();

  const topic = (
    await req(base, {
      method: "POST",
      token: admin.accessToken,
      orgId,
      body: { title: `Subs MailSSE ${runId}` },
    })
  ).body.data;

  await req(`${base}/${topic.id}/subscribers/me`, {
    method: "POST",
    token: member.accessToken,
    orgId,
  });

  const ticket = (
    await req("/api/v1/realtime/ticket", {
      method: "POST",
      token: member.accessToken,
      orgId,
      body: {},
    })
  ).body.data;

  let expectedMessageId: string | null = null;
  const pending: { name: string; payload: { messageId?: string; reason?: string; recipientUserId?: string } }[] = [];
  let resolveHit: ((env: (typeof pending)[number]) => void) | null = null;
  const hitPromise = new Promise<(typeof pending)[number]>((resolve) => {
    resolveHit = resolve;
  });

  function consider(env: (typeof pending)[number]) {
    if (
      env.name !== "discussion_notify" ||
      env.payload?.reason !== "subscription" ||
      env.payload?.recipientUserId !== member.user.id
    ) {
      return;
    }
    if (expectedMessageId != null && env.payload.messageId === expectedMessageId) {
      resolveHit?.(env);
      return;
    }
    pending.push(env);
  }

  const ac = new AbortController();
  const sseLoop = (async () => {
    const res = await fetch(`${REALTIME}/events?ticket=${encodeURIComponent(ticket.ticket)}`, {
      signal: ac.signal,
      headers: { Accept: "text/event-stream" },
    });
    if (!res.ok || !res.body) throw new Error(`sse ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const chunks = buf.split("\n\n");
      buf = chunks.pop() ?? "";
      for (const chunk of chunks) {
        const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!dataLine) continue;
        const raw = dataLine.slice(5).trim();
        try {
          consider(JSON.parse(raw));
        } catch {
          /* ignore */
        }
      }
    }
  })();

  await new Promise((r) => setTimeout(r, 800));
  const since = Date.now();
  const posted = await req(`${base}/${topic.id}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: `subscription notify please Subs-${runId}` },
  });
  expectedMessageId = (posted.body as { data: { id: string } }).data.id;
  const already = pending.find((e) => e.payload.messageId === expectedMessageId);
  if (already) resolveHit?.(already);

  const event = await Promise.race([
    hitPromise,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error("sse timeout")), 15_000)),
  ]);
  ac.abort();
  void sseLoop.catch(() => undefined);

  console.log(
    "PASS: personal SSE discussion_notify reason=subscription",
    event.payload.recipientUserId,
    `messageId=${expectedMessageId}`,
  );

  const mail = await waitMail(member.user.email, "posted in", since);
  console.log("PASS: Mailpit subscription email", mail.Subject, mail.ID);
}

main().catch((e) => {
  console.error("FAIL", e);
  process.exit(1);
});
