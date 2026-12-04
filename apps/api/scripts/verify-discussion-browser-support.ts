import { seedPassword } from "./seed-password.js";

const API = "http://127.0.0.1:3000";
async function login(email: string) {
  const r = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: seedPassword() }),
  });
  return ((await r.json()) as { data: { accessToken: string } }).data;
}
const a = await login("admin-a@acme.example");
const orgId = (
  (await (
    await fetch(`${API}/api/v1/orgs`, { headers: { Authorization: `Bearer ${a.accessToken}` } })
  ).json()) as { data: { organizations: { id: string }[] } }
).data.organizations[0].id;
const projectId = "00000000-0000-4000-8000-000000000021";
const discussionId = "3c25e475-59fb-4aaa-ab93-f7e90b8b23a9";
const msgs = (
  (await (
    await fetch(
      `${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages`,
      { headers: { Authorization: `Bearer ${a.accessToken}`, "X-Org-Id": orgId } },
    )
  ).json()) as { data: { messages: { id: string; body: string }[] } }
).data.messages;
const mid = msgs[0].id;
const patch = await fetch(
  `${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages/${mid}`,
  {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${a.accessToken}`,
      "X-Org-Id": orgId,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ body: "Admin browser message EDITED" }),
  },
);
const body = (await patch.json()) as { data: { body: string } };
console.log("patch", patch.status, body.data?.body);

// member reply
const m = await login("member-a@acme.example");
const reply = await fetch(
  `${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages`,
  {
    method: "POST",
    headers: {
      Authorization: `Bearer ${m.accessToken}`,
      "X-Org-Id": orgId,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ body: "Member browser reply" }),
  },
);
console.log("member reply", reply.status);

// client create topic
const c = await login("client-a@acme.example");
const topic = await fetch(`${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${c.accessToken}`,
    "X-Org-Id": orgId,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ title: "Client browser topic" }),
});
const topicBody = (await topic.json()) as { data: { id: string } };
console.log("client topic", topic.status, topicBody.data?.id);

// admin-b forged access
const b = await login("admin-b@globex.example");
const denied = await fetch(
  `${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}`,
  { headers: { Authorization: `Bearer ${b.accessToken}`, "X-Org-Id": orgId } },
);
console.log("cross-org forged", denied.status);

// load older on verify topic - find by title
const list = (
  (await (
    await fetch(`${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions?limit=20`, {
      headers: { Authorization: `Bearer ${a.accessToken}`, "X-Org-Id": orgId },
    })
  ).json()) as { data: { discussions: { id: string; title: string }[] } }
).data.discussions;
const verify = list.find((d) => d.title.startsWith("Verify Core"));
if (verify) {
  const p0 = (
    (await (
      await fetch(
        `${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${verify.id}/messages?limit=2`,
        { headers: { Authorization: `Bearer ${a.accessToken}`, "X-Org-Id": orgId } },
      )
    ).json()) as { data: { messages: { body: string }[]; nextCursor: string | null } }
  ).data;
  console.log(
    "load-older page0",
    p0.messages.map((m) => m.body),
    "cursor",
    Boolean(p0.nextCursor),
  );
  if (p0.nextCursor) {
    const p1 = (
      (await (
        await fetch(
          `${API}/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${verify.id}/messages?limit=2&cursor=${encodeURIComponent(p0.nextCursor)}`,
          { headers: { Authorization: `Bearer ${a.accessToken}`, "X-Org-Id": orgId } },
        )
      ).json()) as { data: { messages: { body: string }[] } }
    ).data;
    console.log("load-older page1", p1.messages.map((m) => m.body));
  }
}
