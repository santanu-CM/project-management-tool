import { seedPassword } from "./seed-password.js";

const API = "http://127.0.0.1:3000";
const EVENTS = "http://127.0.0.1:8083";

async function login(email: string) {
  const r = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: seedPassword() }),
  });
  const j = (await r.json()) as { data: { accessToken: string } };
  return j.data;
}

async function main() {
  const admin = await login("admin-a@acme.example");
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
  const disc = (await (
    await fetch(`${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${admin.accessToken}`,
        "X-Org-Id": orgId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: `SSE verify ${Date.now()}` }),
    })
  ).json()) as { data: { id: string } };
  const discussionId = disc.data.id;
  const ticketRes = (await (
    await fetch(`${API}/api/v1/realtime/ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admin.accessToken}`, "X-Org-Id": orgId },
    })
  ).json()) as { data: { ticket: string } };
  const ticket = ticketRes.data.ticket;
  console.log("ticket ok", Boolean(ticket), "discussion", discussionId);

  let got = false;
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
            payload?: { discussionId?: string };
          };
          console.log("SSE event", ev.name, ev.payload?.discussionId);
          if (ev.name === "discussion_message_added" && ev.payload?.discussionId === discussionId) {
            got = true;
            ac.abort();
          }
        } catch {
          /* ignore */
        }
      }
    }
  });

  await new Promise((r) => setTimeout(r, 800));
  const post = (await (
    await fetch(
      `${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${admin.accessToken}`,
          "X-Org-Id": orgId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ body: "sse hello" }),
      },
    )
  ).json()) as { data: { id: string } };
  console.log("posted", post.data?.id);

  await Promise.race([
    ssePromise.catch(() => undefined),
    new Promise((r) => setTimeout(r, 6000)),
  ]);
  console.log(got ? "PASS: SSE received discussion_message_added" : "FAIL: no SSE event");
  process.exit(got ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
