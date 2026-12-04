/**
 * Category runtime smoke - categories, title, archive/trash.
 * Run: npx tsx --env-file=.env scripts/verify-discussion-categories.ts
 */
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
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
  const body = (await res.json()) as Envelope<T>;
  return { status: res.status, body };
}

async function login(email: string) {
  const { status, body } = await req<{ accessToken: string }>("/api/v1/auth/login", {
    method: "POST",
    body: { email, password: PASS },
  });
  if (status !== 200 || !body.data?.accessToken) {
    throw new Error(`login failed ${email}: ${status}`);
  }
  return body.data;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
}

function ok(msg: string) {
  console.log(`PASS: ${msg}`);
}

async function main() {
  const admin = await login("admin-a@acme.example");
  const member = await login("member-a@acme.example");
  ok("logins");

  const orgs = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", {
    token: admin.accessToken,
  });
  const orgId = orgs.body.data!.organizations[0].id;
  const projects = await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgId}/projects`, {
    token: admin.accessToken,
    orgId,
  });
  const projectId = projects.body.data!.projects[0].id;
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}`;

  const cat = await req<{ id: string; name: string }>(`${base}/discussion-categories`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { name: `Category-${Date.now()}` },
  });
  assert(cat.status === 201, `create category ${cat.status}`);
  const categoryId = cat.body.data!.id;
  ok("create category");

  const topic = await req<{
    id: string;
    title: string;
    updatedAt: string;
    categoryId: string | null;
  }>(`${base}/discussions`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: "Category topic", categoryId },
  });
  assert(topic.status === 201, `create topic ${topic.status}`);
  assert(topic.body.data!.categoryId === categoryId, "category assigned");
  const discussionId = topic.body.data!.id;
  const updatedAt0 = topic.body.data!.updatedAt;
  ok("create topic with category");

  const renamed = await req<{ title: string; updatedAt: string }>(
    `${base}/discussions/${discussionId}`,
    {
      method: "PATCH",
      token: admin.accessToken,
      orgId,
      body: { title: "Category renamed" },
    },
  );
  assert(renamed.status === 200, `rename ${renamed.status}`);
  assert(renamed.body.data!.title === "Category renamed", "title updated");
  assert(renamed.body.data!.updatedAt === updatedAt0, "rename must not bump updatedAt");
  ok("rename preserves updatedAt");

  const archived = await req<{ archivedAt: string | null }>(
    `${base}/discussions/${discussionId}/archive`,
    { method: "POST", token: admin.accessToken, orgId },
  );
  assert(archived.status === 200 && archived.body.data!.archivedAt, "archive");
  ok("archive");

  const postBlocked = await req(`${base}/discussions/${discussionId}/messages`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { body: "should fail" },
  });
  assert(postBlocked.status === 409, `post archived ${postBlocked.status}`);
  assert(postBlocked.body.error?.code === "DISCUSSION_ARCHIVED", "DISCUSSION_ARCHIVED");
  ok("post blocked when archived");

  const activeList = await req<{ discussions: { id: string }[] }>(
    `${base}/discussions?lifecycle=active`,
    { token: admin.accessToken, orgId },
  );
  assert(
    !activeList.body.data!.discussions.some((d) => d.id === discussionId),
    "archived hidden from active",
  );
  ok("active list excludes archived");

  const memberArchive = await req(`${base}/discussions/${discussionId}/trash`, {
    method: "POST",
    token: member.accessToken,
    orgId,
  });
  assert(memberArchive.status === 403, "member cannot trash");
  ok("member cannot trash");

  await req(`${base}/discussions/${discussionId}/unarchive`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
  });
  const trashed = await req<{ deletedAt: string | null }>(
    `${base}/discussions/${discussionId}/trash`,
    { method: "POST", token: admin.accessToken, orgId },
  );
  assert(trashed.status === 200 && trashed.body.data!.deletedAt, "trash");
  ok("trash");

  const memberGet = await req(`${base}/discussions/${discussionId}`, {
    token: member.accessToken,
    orgId,
  });
  assert(memberGet.status === 404, "member cannot see trashed");
  ok("trashed invisible to member");

  const restored = await req<{ deletedAt: string | null; archivedAt: string | null }>(
    `${base}/discussions/${discussionId}/restore`,
    { method: "POST", token: admin.accessToken, orgId },
  );
  assert(
    restored.status === 200 &&
      !restored.body.data!.deletedAt &&
      !restored.body.data!.archivedAt,
    "restore to active",
  );
  ok("restore to active");

  const deleted = await req(`${base}/discussion-categories/${categoryId}`, {
    method: "DELETE",
    token: admin.accessToken,
    orgId,
  });
  assert(deleted.status === 200, `delete category ${deleted.status}`);
  const afterDelete = await req<{ categoryId: string | null }>(
    `${base}/discussions/${discussionId}`,
    { token: admin.accessToken, orgId },
  );
  assert(afterDelete.body.data!.categoryId === null, "category delete SET NULL");
  ok("category delete SET NULL");

  console.log("\nAll category smoke checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
