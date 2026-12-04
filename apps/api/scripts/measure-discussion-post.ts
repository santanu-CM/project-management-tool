/**
 * Timed Discussion message POST - reports client RTT and server responseTime header/log.
 * Also times a comment POST for comparison.
 */
import { seedPassword } from "./seed-password.js";

const API = "http://127.0.0.1:3000";

async function login(email: string) {
  const r = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: seedPassword() }),
  });
  if (!r.ok) throw new Error(`login ${r.status}`);
  return ((await r.json()) as { data: { accessToken: string } }).data.accessToken;
}

async function timed(
  label: string,
  fn: () => Promise<Response>,
): Promise<{ label: string; ms: number; status: number }> {
  const t0 = performance.now();
  const res = await fn();
  const ms = Math.round(performance.now() - t0);
  await res.text();
  return { label, ms, status: res.status };
}

const token = await login("admin-a@acme.example");
const orgId = (
  (await (
    await fetch(`${API}/api/v1/orgs`, { headers: { Authorization: `Bearer ${token}` } })
  ).json()) as { data: { organizations: { id: string }[] } }
).data.organizations[0].id;
const projectId = "00000000-0000-4000-8000-000000000021";
const hdr = {
  Authorization: `Bearer ${token}`,
  "X-Org-Id": orgId,
  "Content-Type": "application/json",
};

// Ensure a topic exists
const topicRes = await fetch(`${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions`, {
  method: "POST",
  headers: hdr,
  body: JSON.stringify({ title: `Timing probe ${Date.now()}` }),
});
const discussionId = ((await topicRes.json()) as { data: { id: string } }).data.id;

const results = [];
for (let i = 0; i < 5; i++) {
  results.push(
    await timed(`discussion_message_${i}`, () =>
      fetch(
        `${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages`,
        {
          method: "POST",
          headers: hdr,
          body: JSON.stringify({ body: `timing-${i}-${Date.now()}` }),
        },
      ),
    ),
  );
}

// Compare: comment create on a known seeded task if available
const board = await (
  await fetch(`${API}/api/v1/orgs/${orgId}/projects/${projectId}/board`, {
    headers: { Authorization: `Bearer ${token}`, "X-Org-Id": orgId },
  })
).json();
const taskId =
  (board as { data?: { columns?: { tasks?: { id: string }[] }[] } }).data?.columns
    ?.flatMap((c) => c.tasks ?? [])
    ?.find((t) => t.id)?.id ?? null;

if (taskId) {
  for (let i = 0; i < 3; i++) {
    results.push(
      await timed(`comment_${i}`, () =>
        fetch(`${API}/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/comments`, {
          method: "POST",
          headers: hdr,
          body: JSON.stringify({ body: `comment-timing-${i}` }),
        }),
      ),
    );
  }
} else {
  console.log("no task for comment compare");
}

// Redis ping RTT from host
const redisT0 = performance.now();
const { execSync } = await import("node:child_process");
execSync("docker exec cm-pm-redis redis-cli PING", { stdio: "pipe" });
results.push({
  label: "redis_cli_PING",
  ms: Math.round(performance.now() - redisT0),
  status: 0,
});

console.log(JSON.stringify({ discussionId, results }, null, 2));
const msgTimes = results.filter((r) => r.label.startsWith("discussion_message")).map((r) => r.ms);
const avg = msgTimes.reduce((a, b) => a + b, 0) / msgTimes.length;
console.log(
  `discussion_message avg=${Math.round(avg)}ms min=${Math.min(...msgTimes)} max=${Math.max(...msgTimes)}`,
);
