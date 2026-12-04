/**
 * Mention personal SSE: member ticket receives discussion_notify (not org-wide only).
 * Run: npx tsx --env-file=.env scripts/verify-discussion-mentions-sse.ts
 */
import { seedPassword } from "./seed-password.js";

const API = "http://127.0.0.1:3000";
const EVENTS = "http://127.0.0.1:8083";
const PASS = seedPassword();

async function login(email: string) {
  const r = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASS }),
  });
  const j = (await r.json()) as { data: { accessToken: string; user: { id: string } } };
  return j.data;
}

async function main() {
  const admin = await login("admin-a@acme.example");
  const member = await login("member-a@acme.example");
  const orgs = (await (
    await fetch(`${API}/api/v1/orgs`, {
      headers: { Authorization: `Bearer ${admin.accessToken}` },
    })
  ).json()) as { data: { organizations: { id: string }[] } };
  const orgId = orgs.data.organizations[0].id;
  const projects = (await (
    await fetch(`${API}/api/v1/orgs/${orgId}/projects`, {
      headers: { Authorization: `Bearer ${admin.accessToken}`, "X-Org-Id": orgId },
    })
  ).json()) as { data: { projects: { id: string }[] } };
  const projectId = projects.data.projects[0].id;

  const ticketRes = (await (
    await fetch(`${API}/api/v1/realtime/ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${member.accessToken}`, "X-Org-Id": orgId },
    })
  ).json()) as { data: { ticket: string } };
  const ticket = ticketRes.data.ticket;

  let gotNotify = false;
  let gotPageSync = false;
  const ac = new AbortController();
  const ssePromise = fetch(`${EVENTS}/events?ticket=${encodeURIComponent(ticket)}`, {
    signal: ac.signal,
    headers: { Accept: "text/event-stream" },
  }).then(async (res) => {
    console.log("sse status", res.status);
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
          const ev = JSON.parse(line.slice(5).trim()) as {
            name?: string;
            payload?: { recipientUserId?: string; discussionId?: string };
          };
          console.log("SSE event", ev.name, ev.payload);
          if (
            ev.name === "discussion_notify" &&
            ev.payload?.recipientUserId === member.user.id
          ) {
            gotNotify = true;
          }
          if (ev.name === "discussion_message_added") {
            gotPageSync = true;
          }
          if (gotNotify) ac.abort();
        } catch {
          /* ignore */
        }
      }
    }
  });

  await new Promise((r) => setTimeout(r, 800));

  const disc = (await (
    await fetch(`${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${admin.accessToken}`,
        "X-Org-Id": orgId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: `Mentions SSE ${Date.now()}` }),
    })
  ).json()) as { data: { id: string } };

  await fetch(
    `${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${disc.data.id}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${admin.accessToken}`,
        "X-Org-Id": orgId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        body: "sse mention",
        mentionUserIds: [member.user.id],
      }),
    },
  );

  await Promise.race([
    ssePromise.catch(() => undefined),
    new Promise((r) => setTimeout(r, 8000)),
  ]);

  console.log(
    gotNotify
      ? "PASS: personal discussion_notify SSE to recipientUserId"
      : "FAIL: no personal discussion_notify",
  );
  console.log(
    gotPageSync
      ? "PASS: discussion_message_added still delivered (page sync)"
      : "NOTE: discussion_message_added not observed on this connection (timing)",
  );
  process.exit(gotNotify ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
