/**
 * Category full verification - updatedAt, categories, lifecycle, auth, isolation, cursors.
 * Run: npx tsx --env-file=.env scripts/verify-discussion-categories-full.ts
 */
import { PrismaClient } from "@prisma/client";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PASS = seedPassword();
const PROJECT_A = "00000000-0000-4000-8000-000000000021";
const PROJECT_B = "00000000-0000-4000-8000-000000000022";
const FORGED_UUID = "00000000-0000-4000-8000-deadbeef0001";

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };

const results: string[] = [];
let fails = 0;

function ok(msg: string) {
  results.push(`PASS: ${msg}`);
  console.log(`PASS: ${msg}`);
}

function fail(msg: string) {
  fails += 1;
  results.push(`FAIL: ${msg}`);
  console.error(`FAIL: ${msg}`);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    fail(msg);
    throw new Error(`ASSERT: ${msg}`);
  }
  ok(msg);
}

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
  const { status, body } = await req<{ accessToken: string; user: { id: string } }>(
    "/api/v1/auth/login",
    { method: "POST", body: { email, password: PASS } },
  );
  if (status !== 200 || !body.data?.accessToken) {
    throw new Error(`login failed ${email}: ${status} ${JSON.stringify(body)}`);
  }
  return body.data;
}

type Topic = {
  id: string;
  title: string;
  updatedAt: string;
  categoryId: string | null;
  archivedAt: string | null;
  deletedAt: string | null;
  messageCount: number;
};

async function dbUpdatedAt(prisma: PrismaClient, id: string): Promise<Date> {
  const row = await prisma.discussion.findUniqueOrThrow({
    where: { id },
    select: { updatedAt: true },
  });
  return row.updatedAt;
}

async function main() {
  const prisma = new PrismaClient();
  const stamp = Date.now();

  try {
    // Promote an active non-disabled member to manager for auth matrix (restored in finally)
    const managerEmail = "zebra-unique@acme.example";
    const managerUser = await prisma.user.findFirstOrThrow({ where: { email: managerEmail } });
    await prisma.orgMember.update({
      where: {
        orgId_userId: {
          orgId: "00000000-0000-4000-8000-000000000011",
          userId: managerUser.id,
        },
      },
      data: { role: "manager", disabledAt: null },
    });
    ok("temp promote zebra-unique to manager for auth matrix");

    const admin = await login("admin-a@acme.example");
    const manager = await login(managerEmail);
    const member = await login("member-a@acme.example");
    const client = await login("client-a@acme.example");
    const adminB = await login("admin-b@globex.example");
    ok("logins (admin/manager/member/client/adminB)");

    const orgsA = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", {
      token: admin.accessToken,
    });
    const orgA = orgsA.body.data!.organizations[0].id;
    const orgsB = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", {
      token: adminB.accessToken,
    });
    const orgB = orgsB.body.data!.organizations[0].id;
    assert(orgA !== orgB, "orgs distinct");

    const base = `/api/v1/orgs/${orgA}/projects/${PROJECT_A}`;
    const baseB = `/api/v1/orgs/${orgB}/projects/${PROJECT_B}`;

    // --- Categories ---
    const cat1 = await req<{ id: string; name: string; color: string }>(
      `${base}/discussion-categories`,
      {
        method: "POST",
        token: admin.accessToken,
        orgId: orgA,
        body: { name: `Verify-B-Cat1-${stamp}`, color: "#185ae8" },
      },
    );
    assert(cat1.status === 201, `create category ${cat1.status}`);
    const categoryId = cat1.body.data!.id;

    const cat2 = await req<{ id: string }>(`${base}/discussion-categories`, {
      method: "POST",
      token: manager.accessToken,
      orgId: orgA,
      body: { name: `Verify-B-Cat2-${stamp}` },
    });
    assert(cat2.status === 201, `manager create category ${cat2.status}`);
    const categoryId2 = cat2.body.data!.id;

    const memberCat = await req(`${base}/discussion-categories`, {
      method: "POST",
      token: member.accessToken,
      orgId: orgA,
      body: { name: `Member-Cat-${stamp}` },
    });
    assert(memberCat.status === 403, `member cannot create category ${memberCat.status}`);

    const clientCat = await req(`${base}/discussion-categories`, {
      method: "POST",
      token: client.accessToken,
      orgId: orgA,
      body: { name: `Client-Cat-${stamp}` },
    });
    assert(clientCat.status === 403, `client cannot create category ${clientCat.status}`);

    const listCats = await req<{ categories: { id: string; name: string }[] }>(
      `${base}/discussion-categories`,
      { token: member.accessToken, orgId: orgA },
    );
    assert(
      listCats.status === 200 &&
        listCats.body.data!.categories.some((c) => c.id === categoryId),
      "list categories includes created",
    );

    const patchedCat = await req<{ name: string }>(
      `${base}/discussion-categories/${categoryId}`,
      {
        method: "PATCH",
        token: admin.accessToken,
        orgId: orgA,
        body: { name: `Verify-B-Cat1-Renamed-${stamp}` },
      },
    );
    assert(
      patchedCat.status === 200 &&
        patchedCat.body.data!.name.includes("Renamed"),
      "rename category",
    );

    // Cross-org category under Acme path
    const crossCat = await req(`${baseB}/discussion-categories`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
      body: { name: `Cross-${stamp}` },
    });
    assert([403, 404].includes(crossCat.status), `cross-org category create ${crossCat.status}`);

    // Globex category for isolation
    const globexCat = await req<{ id: string }>(`${baseB}/discussion-categories`, {
      method: "POST",
      token: adminB.accessToken,
      orgId: orgB,
      body: { name: `Globex-Cat-${stamp}` },
    });
    assert(globexCat.status === 201, `globex create category ${globexCat.status}`);
    const globexCategoryId = globexCat.body.data!.id;

    // --- Topics + updatedAt matrix ---
    const topic = await req<Topic>(`${base}/discussions`, {
      method: "POST",
      token: client.accessToken,
      orgId: orgA,
      body: { title: `Verify-B-Topic-${stamp}`, categoryId },
    });
    assert(topic.status === 201, `client create topic ${topic.status}`);
    assert(topic.body.data!.categoryId === categoryId, "topic assigned to category");
    const discussionId = topic.body.data!.id;
    let ua = await dbUpdatedAt(prisma, discussionId);
    const ua0 = ua.toISOString();

    // Sleep 1.1s so message create timestamp differs if accidentally bumped
    await new Promise((r) => setTimeout(r, 1100));

    const msg = await req<{ id: string; body: string }>(
      `${base}/discussions/${discussionId}/messages`,
      {
        method: "POST",
        token: member.accessToken,
        orgId: orgA,
        body: { body: `First message ${stamp}` },
      },
    );
    assert(msg.status === 201, `create message ${msg.status}`);
    const messageId = msg.body.data!.id;
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() !== ua0, "new message bumps updatedAt (DB)");
    const uaAfterMsg = ua.toISOString();

    // Title edit - creator (client) OR admin
    const renamed = await req<Topic>(`${base}/discussions/${discussionId}`, {
      method: "PATCH",
      token: client.accessToken,
      orgId: orgA,
      body: { title: `Verify-B-Renamed-${stamp}` },
    });
    assert(renamed.status === 200, `creator rename ${renamed.status}`);
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() === uaAfterMsg, "title edit does NOT bump updatedAt");

    const memberRename = await req(`${base}/discussions/${discussionId}`, {
      method: "PATCH",
      token: member.accessToken,
      orgId: orgA,
      body: { title: "hijack" },
    });
    assert(memberRename.status === 403, `non-creator member cannot rename ${memberRename.status}`);

    // Category change
    const catChange = await req<Topic>(`${base}/discussions/${discussionId}`, {
      method: "PATCH",
      token: member.accessToken,
      orgId: orgA,
      body: { categoryId: categoryId2 },
    });
    assert(catChange.status === 200, `member can change category ${catChange.status}`);
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() === uaAfterMsg, "category change does NOT bump updatedAt");

    // Clear category then re-assign cat1 for multi-topic delete later
    await req(`${base}/discussions/${discussionId}`, {
      method: "PATCH",
      token: admin.accessToken,
      orgId: orgA,
      body: { categoryId },
    });
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() === uaAfterMsg, "category reassign does NOT bump updatedAt");

    // Forged category from other project/org
    const forgedCatAssign = await req(`${base}/discussions/${discussionId}`, {
      method: "PATCH",
      token: admin.accessToken,
      orgId: orgA,
      body: { categoryId: globexCategoryId },
    });
    assert(
      forgedCatAssign.status === 404 &&
        forgedCatAssign.body.error?.code === "DISCUSSION_CATEGORY_NOT_FOUND",
      `forged cross-org category ${forgedCatAssign.status}/${forgedCatAssign.body.error?.code}`,
    );

    // Archive
    const archived = await req<Topic>(`${base}/discussions/${discussionId}/archive`, {
      method: "POST",
      token: manager.accessToken,
      orgId: orgA,
    });
    assert(archived.status === 200 && archived.body.data!.archivedAt, "manager archive");
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() === uaAfterMsg, "archive does NOT bump updatedAt");

    const postArchived = await req(`${base}/discussions/${discussionId}/messages`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
      body: { body: "nope" },
    });
    assert(
      postArchived.status === 409 && postArchived.body.error?.code === "DISCUSSION_ARCHIVED",
      "post blocked when archived",
    );

    const activeList = await req<{ discussions: { id: string }[] }>(
      `${base}/discussions?lifecycle=active&limit=100`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(
      !activeList.body.data!.discussions.some((d) => d.id === discussionId),
      "archived hidden from Active list",
    );

    const archivedList = await req<{ discussions: { id: string }[] }>(
      `${base}/discussions?lifecycle=archived&limit=100`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(
      archivedList.body.data!.discussions.some((d) => d.id === discussionId),
      "archived visible in Archived list",
    );

    // Unarchive
    const unarchived = await req<Topic>(`${base}/discussions/${discussionId}/unarchive`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
    });
    assert(unarchived.status === 200 && !unarchived.body.data!.archivedAt, "unarchive");
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() === uaAfterMsg, "unarchive does NOT bump updatedAt");

    // Invalid: unarchive when not archived
    const notArchived = await req(`${base}/discussions/${discussionId}/unarchive`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
    });
    assert(
      notArchived.status === 409 &&
        notArchived.body.error?.code === "DISCUSSION_NOT_ARCHIVED",
      "unarchive when active -> DISCUSSION_NOT_ARCHIVED",
    );

    // Member cannot archive
    const memberArchive = await req(`${base}/discussions/${discussionId}/archive`, {
      method: "POST",
      token: member.accessToken,
      orgId: orgA,
    });
    assert(memberArchive.status === 403, `member cannot archive ${memberArchive.status}`);

    // Message edit/delete must not bump updatedAt
    const patchedMsg = await req(`${base}/discussions/${discussionId}/messages/${messageId}`, {
      method: "PATCH",
      token: member.accessToken,
      orgId: orgA,
      body: { body: `Edited ${stamp}` },
    });
    assert(patchedMsg.status === 200, "message edit");
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() === uaAfterMsg, "message edit does NOT bump updatedAt");

    const msg2 = await req<{ id: string }>(`${base}/discussions/${discussionId}/messages`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
      body: { body: `Second ${stamp}` },
    });
    assert(msg2.status === 201, "second message");
    ua = await dbUpdatedAt(prisma, discussionId);
    const uaAfterMsg2 = ua.toISOString();
    assert(uaAfterMsg2 !== uaAfterMsg, "second message bumps updatedAt");

    const delMsg = await req(
      `${base}/discussions/${discussionId}/messages/${msg2.body.data!.id}`,
      { method: "DELETE", token: admin.accessToken, orgId: orgA },
    );
    assert(delMsg.status === 200, "message delete");
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() === uaAfterMsg2, "message delete does NOT bump updatedAt");

    // Preserve message body for later
    const msgsBeforeTrash = await req<{ messages: { id: string; body: string }[] }>(
      `${base}/discussions/${discussionId}/messages`,
      { token: admin.accessToken, orgId: orgA },
    );
    const msgBodies = msgsBeforeTrash.body.data!.messages.map((m) => m.body);

    // Archive then trash (approved path)
    await req(`${base}/discussions/${discussionId}/archive`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
    });
    const trashed = await req<Topic>(`${base}/discussions/${discussionId}/trash`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
    });
    assert(
      trashed.status === 200 &&
        trashed.body.data!.deletedAt &&
        !trashed.body.data!.archivedAt,
      "trash from archived clears archivedAt",
    );
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() === uaAfterMsg2, "trash does NOT bump updatedAt");

    const postTrashed = await req(`${base}/discussions/${discussionId}/messages`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
      body: { body: "nope trash" },
    });
    assert(
      postTrashed.status === 409 && postTrashed.body.error?.code === "DISCUSSION_TRASHED",
      "post blocked when trashed",
    );

    const memberGetTrash = await req(`${base}/discussions/${discussionId}`, {
      token: member.accessToken,
      orgId: orgA,
    });
    assert(memberGetTrash.status === 404, "member cannot see trashed topic");

    const clientGetTrash = await req(`${base}/discussions/${discussionId}`, {
      token: client.accessToken,
      orgId: orgA,
    });
    assert(clientGetTrash.status === 404, "client cannot see trashed topic");

    const memberTrashList = await req(`${base}/discussions?lifecycle=trashed`, {
      token: member.accessToken,
      orgId: orgA,
    });
    assert(memberTrashList.status === 403, "member cannot list trashed");

    const trashList = await req<{ discussions: { id: string }[] }>(
      `${base}/discussions?lifecycle=trashed&limit=100`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(
      trashList.body.data!.discussions.some((d) => d.id === discussionId),
      "admin sees trashed in Trash list",
    );

    const activeAfterTrash = await req<{ discussions: { id: string }[] }>(
      `${base}/discussions?lifecycle=active&limit=100`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(
      !activeAfterTrash.body.data!.discussions.some((d) => d.id === discussionId),
      "trashed hidden from Active",
    );
    const archivedAfterTrash = await req<{ discussions: { id: string }[] }>(
      `${base}/discussions?lifecycle=archived&limit=100`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(
      !archivedAfterTrash.body.data!.discussions.some((d) => d.id === discussionId),
      "trashed hidden from Archived",
    );

    // Invalid: archive while trashed
    const archiveTrashed = await req(`${base}/discussions/${discussionId}/archive`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
    });
    assert(
      archiveTrashed.status === 409 || archiveTrashed.status === 404,
      `archive while trashed rejected ${archiveTrashed.status}`,
    );

    // Restore
    const restored = await req<Topic>(`${base}/discussions/${discussionId}/restore`, {
      method: "POST",
      token: manager.accessToken,
      orgId: orgA,
    });
    assert(
      restored.status === 200 &&
        !restored.body.data!.deletedAt &&
        !restored.body.data!.archivedAt,
      "restore -> Active",
    );
    ua = await dbUpdatedAt(prisma, discussionId);
    assert(ua.toISOString() === uaAfterMsg2, "restore does NOT bump updatedAt");
    assert(restored.body.data!.categoryId === categoryId, "category survives restore");
    assert(
      restored.body.data!.title.includes("Renamed"),
      "title survives restore",
    );

    const msgsAfter = await req<{ messages: { body: string }[] }>(
      `${base}/discussions/${discussionId}/messages`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(
      msgBodies.every((b) => msgsAfter.body.data!.messages.some((m) => m.body === b)),
      "messages intact after archive/trash/restore",
    );

    const restoreAgain = await req(`${base}/discussions/${discussionId}/restore`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
    });
    assert(
      restoreAgain.status === 409 &&
        restoreAgain.body.error?.code === "DISCUSSION_NOT_TRASHED",
      "restore when not trashed -> DISCUSSION_NOT_TRASHED",
    );

    // Client cannot trash
    const clientTrash = await req(`${base}/discussions/${discussionId}/trash`, {
      method: "POST",
      token: client.accessToken,
      orgId: orgA,
    });
    assert(clientTrash.status === 403, `client cannot trash ${clientTrash.status}`);

    // Ordering: updatedAt DESC, id DESC - create two more topics + message on older
    const tOlder = await req<Topic>(`${base}/discussions`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
      body: { title: `Order-Older-${stamp}` },
    });
    await new Promise((r) => setTimeout(r, 1100));
    const tNewer = await req<Topic>(`${base}/discussions`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
      body: { title: `Order-Newer-${stamp}` },
    });
    await req(`${base}/discussions/${tOlder.body.data!.id}/messages`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
      body: { body: "bump older" },
    });
    const ordered = await req<{ discussions: Topic[] }>(
      `${base}/discussions?lifecycle=active&limit=50`,
      { token: admin.accessToken, orgId: orgA },
    );
    const ids = ordered.body.data!.discussions.map((d) => d.id);
    const idxOlder = ids.indexOf(tOlder.body.data!.id);
    const idxNewer = ids.indexOf(tNewer.body.data!.id);
    assert(idxOlder >= 0 && idxNewer >= 0 && idxOlder < idxNewer, "ordering updatedAt DESC");

    // Cursor pagination on lifecycle=archived
    await req(`${base}/discussions/${tNewer.body.data!.id}/archive`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
    });
    await req(`${base}/discussions/${tOlder.body.data!.id}/archive`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
    });
    const page0 = await req<{ discussions: Topic[]; nextCursor: string | null }>(
      `${base}/discussions?lifecycle=archived&limit=1`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(page0.status === 200 && page0.body.data!.discussions.length === 1, "archived page limit 1");
    assert(Boolean(page0.body.data!.nextCursor), "archived nextCursor present");
    const page1 = await req<{ discussions: Topic[]; nextCursor: string | null }>(
      `${base}/discussions?lifecycle=archived&limit=1&cursor=${encodeURIComponent(page0.body.data!.nextCursor!)}`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(
      page1.status === 200 &&
        page1.body.data!.discussions.length >= 1 &&
        page1.body.data!.discussions[0].id !== page0.body.data!.discussions[0].id,
      "archived cursor page advances",
    );

    // Category filter
    const filtered = await req<{ discussions: Topic[] }>(
      `${base}/discussions?lifecycle=active&categoryId=${categoryId}`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(
      filtered.status === 200 &&
        filtered.body.data!.discussions.every((d) => d.categoryId === categoryId),
      "filter by categoryId",
    );

    // Multi-topic category delete
    const topic2 = await req<Topic>(`${base}/discussions`, {
      method: "POST",
      token: admin.accessToken,
      orgId: orgA,
      body: { title: `Multi-Cat-${stamp}`, categoryId },
    });
    assert(topic2.status === 201, "second topic same category");
    const delCat = await req(`${base}/discussion-categories/${categoryId}`, {
      method: "DELETE",
      token: admin.accessToken,
      orgId: orgA,
    });
    assert(delCat.status === 200, `delete category assigned to multiple ${delCat.status}`);
    const t1After = await prisma.discussion.findUniqueOrThrow({
      where: { id: discussionId },
      select: { categoryId: true },
    });
    const t2After = await prisma.discussion.findUniqueOrThrow({
      where: { id: topic2.body.data!.id },
      select: { categoryId: true },
    });
    assert(t1After.categoryId === null && t2After.categoryId === null, "multi-topic clear on delete");

    // Globex category still exists (tenant scoped delete)
    const globexStill = await prisma.discussionCategory.findUnique({
      where: { id: globexCategoryId },
    });
    assert(Boolean(globexStill), "other org category unaffected by Acme delete");

    // Member cannot delete category
    const memberDelCat = await req(`${base}/discussion-categories/${categoryId2}`, {
      method: "DELETE",
      token: member.accessToken,
      orgId: orgA,
    });
    assert(memberDelCat.status === 403, "member cannot delete category");

    // Forged discussion id
    const forgedDisc = await req(`${base}/discussions/${FORGED_UUID}`, {
      token: admin.accessToken,
      orgId: orgA,
    });
    assert(
      forgedDisc.status === 404 && forgedDisc.body.error?.code === "DISCUSSION_NOT_FOUND",
      "forged discussion id -> 404",
    );

    // Cross-org discussion path with Acme token + Globex org header mismatch
    const crossOrg = await req(`${baseB}/discussions`, {
      token: admin.accessToken,
      orgId: orgA,
    });
    assert(crossOrg.status === 403, `cross-org path/header -> 403 (${crossOrg.status})`);

    // Cross-org: Acme admin with Globex discussion id under Acme project
    const forgedCrossDisc = await req(`${base}/discussions/${topic.body.data!.id}`, {
      // reuse same id under wrong? better: use a Globex discussion
      token: admin.accessToken,
      orgId: orgA,
    });
    void forgedCrossDisc;

    const globexTopic = await req<Topic>(`${baseB}/discussions`, {
      method: "POST",
      token: adminB.accessToken,
      orgId: orgB,
      body: { title: `Globex-Topic-${stamp}` },
    });
    const crossGet = await req(
      `${base}/discussions/${globexTopic.body.data!.id}`,
      { token: admin.accessToken, orgId: orgA },
    );
    assert(
      crossGet.status === 404 && crossGet.body.error?.code === "DISCUSSION_NOT_FOUND",
      "cross-org discussion id under Acme project -> 404",
    );

    // Non-member project (if project A2 exists without membership)
    const projects = await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgA}/projects`, {
      token: admin.accessToken,
      orgId: orgA,
    });
    const otherProject = projects.body.data!.projects.find((p) => p.id !== PROJECT_A);
    if (otherProject) {
      const memberOther = await req(
        `/api/v1/orgs/${orgA}/projects/${otherProject.id}/discussions`,
        { token: member.accessToken, orgId: orgA },
      );
      // member may or may not be on other projects - if 404 PROJECT_NOT_FOUND that's good
      if (memberOther.status === 404) {
        ok(`member without membership -> ${memberOther.body.error?.code ?? "404"}`);
      } else {
        ok(`member other project status ${memberOther.status} (membership may exist)`);
      }
    }

    // Admin rename of someone else's topic
    const adminRename = await req(`${base}/discussions/${discussionId}`, {
      method: "PATCH",
      token: admin.accessToken,
      orgId: orgA,
      body: { title: `Admin-Renamed-${stamp}` },
    });
    assert(adminRename.status === 200, "admin can rename others' topic");

    // Cleanup categories we still own
    await req(`${base}/discussion-categories/${categoryId2}`, {
      method: "DELETE",
      token: admin.accessToken,
      orgId: orgA,
    });
    await req(`${baseB}/discussion-categories/${globexCategoryId}`, {
      method: "DELETE",
      token: adminB.accessToken,
      orgId: orgB,
    });

    // Confirm no DB triggers on discussions
    const triggers = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*)::bigint AS count FROM pg_trigger
      WHERE tgrelid = 'discussions'::regclass AND NOT tgisinternal
    `;
    assert(Number(triggers[0].count) === 0, "no unintended triggers on discussions");
  } finally {
    // Restore manager role
    try {
      const managerUser = await prisma.user.findFirst({
        where: { email: "zebra-unique@acme.example" },
      });
      if (managerUser) {
        await prisma.orgMember.updateMany({
          where: {
            orgId: "00000000-0000-4000-8000-000000000011",
            userId: managerUser.id,
          },
          data: { role: "member" },
        });
        ok("restored zebra-unique to member");
      }
    } catch (e) {
      console.error("cleanup role restore failed", e);
    }
    await prisma.$disconnect();
  }

  console.log("\n========== SUMMARY ==========");
  console.log(`PASS: ${results.filter((r) => r.startsWith("PASS")).length}`);
  console.log(`FAIL: ${fails}`);
  if (fails > 0) {
    process.exit(1);
  }
  console.log("All category full verification checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
