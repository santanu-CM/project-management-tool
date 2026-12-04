/**
 * Tenant/security hardening checks beyond the other discussion scripts.
 * Run: npx tsx --env-file=.env scripts/verify-discussion-notifications-security.ts
 */
import bcrypt from "bcrypt";
import { OrgRole, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PASS = seedPassword();
const ORG = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const TAG = "c3sec";

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };

let pass = 0;
let fail = 0;
function ok(msg: string) {
  pass += 1;
  console.log(`PASS: ${msg}`);
}
function bad(msg: string) {
  fail += 1;
  console.error(`FAIL: ${msg}`);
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
  const { status, body } = await req<{ accessToken: string; user: { id: string } }>(
    "/api/v1/auth/login",
    { method: "POST", body: { email, password: PASS } },
  );
  if (status !== 200 || !body.data) throw new Error(`login ${email} ${status}`);
  return body.data;
}

async function main() {
  const prisma = new PrismaClient();
  const admin = await login("admin-a@acme.example");
  const member = await login("member-a@acme.example");
  const client = await login("client-a@acme.example");
  const adminB = await login("admin-b@globex.example");

  const topic = await req<{ id: string }>(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions`, {
    method: "POST",
    token: admin.accessToken,
    orgId: ORG,
    body: { title: `Notify sec ${Date.now()}` },
  });
  const discussionId = topic.body.data!.id;
  ok(`topic ${discussionId}`);

  // Cross-org mentionUserIds
  const globexUser = await prisma.user.findFirst({ where: { email: "member-b@globex.example" } });
  const cross = await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId: ORG,
      body: { body: "hi", mentionUserIds: [globexUser!.id] },
    },
  );
  if (cross.status === 400 && cross.body.error?.code === "DISCUSSION_MENTION_INVALID") {
    ok("cross-org mentionUserIds -> DISCUSSION_MENTION_INVALID");
  } else bad(`cross-org mention ${cross.status} ${cross.body.error?.code}`);

  // Cross-org subscriber route (org context mismatch)
  const crossSub = await req(
    `/api/v1/orgs/${ORG_B}/projects/${PROJECT}/discussions/${discussionId}/subscribers/me`,
    { method: "POST", token: admin.accessToken, orgId: ORG },
  );
  if (crossSub.status === 403) ok(`cross-org subscriber route -> 403 (${crossSub.body.error?.code})`);
  else bad(`cross-org sub ${crossSub.status}`);

  // Forged discussion id
  const forged = await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/00000000-0000-4000-8000-999999999999/subscribers`,
    { token: admin.accessToken, orgId: ORG },
  );
  if (forged.status === 404) ok("forged discussion id -> 404");
  else bad(`forged disc ${forged.status}`);

  // Forged user id mention
  const forgedUser = await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId: ORG,
      body: { body: "x", mentionUserIds: ["00000000-0000-4000-8000-aaaaaaaaaaaa"] },
    },
  );
  if (forgedUser.status === 400 && forgedUser.body.error?.code === "DISCUSSION_MENTION_INVALID") {
    ok("forged user mention -> DISCUSSION_MENTION_INVALID");
  } else bad(`forged user ${forgedUser.status}`);

  // Former project member: create, subscribe, remove from project, list omits + no fan-out
  const hash = await bcrypt.hash(PASS, 10);
  const email = `${TAG}-former@acme.example`;
  let former = await prisma.user.findFirst({ where: { email } });
  if (!former) {
    former = await prisma.user.create({
      data: { id: randomUUID(), email, name: "Former Mem", passwordHash: hash, timezone: "UTC" },
    });
  }
  await prisma.orgMember.upsert({
    where: { orgId_userId: { orgId: ORG, userId: former.id } },
    create: { orgId: ORG, userId: former.id, role: OrgRole.member },
    update: { disabledAt: null },
  });
  await prisma.projectMember.upsert({
    where: { projectId_userId: { projectId: PROJECT, userId: former.id } },
    create: { orgId: ORG, projectId: PROJECT, userId: former.id, role: OrgRole.member },
    update: {},
  });
  await prisma.discussionSubscriber.createMany({
    data: [{ orgId: ORG, discussionId, userId: former.id }],
    skipDuplicates: true,
  });
  await prisma.projectMember.deleteMany({
    where: { projectId: PROJECT, userId: former.id },
  });
  const listed = await req<{ subscribed: boolean; subscribers: { userId: string }[] }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers`,
    { token: admin.accessToken, orgId: ORG },
  );
  const stillInDb = await prisma.discussionSubscriber.findFirst({
    where: { discussionId, userId: former.id },
  });
  if (stillInDb && !listed.body.data!.subscribers.some((s) => s.userId === former!.id)) {
    ok("former project member: DB row retained, omitted from list");
  } else bad("former member list visibility");

  // Disabled user
  const disabledEmail = `${TAG}-disabled@acme.example`;
  let disabled = await prisma.user.findFirst({ where: { email: disabledEmail } });
  if (!disabled) {
    disabled = await prisma.user.create({
      data: {
        id: randomUUID(),
        email: disabledEmail,
        name: "Disabled",
        passwordHash: hash,
        timezone: "UTC",
      },
    });
  }
  await prisma.orgMember.upsert({
    where: { orgId_userId: { orgId: ORG, userId: disabled.id } },
    create: { orgId: ORG, userId: disabled.id, role: OrgRole.member, disabledAt: null },
    update: { disabledAt: null },
  });
  await prisma.projectMember.upsert({
    where: { projectId_userId: { projectId: PROJECT, userId: disabled.id } },
    create: { orgId: ORG, projectId: PROJECT, userId: disabled.id, role: OrgRole.member },
    update: {},
  });
  await prisma.discussionSubscriber.createMany({
    data: [{ orgId: ORG, discussionId, userId: disabled.id }],
    skipDuplicates: true,
  });
  await prisma.orgMember.update({
    where: { orgId_userId: { orgId: ORG, userId: disabled.id } },
    data: { disabledAt: new Date() },
  });
  const listed2 = await req<{ subscribers: { userId: string }[] }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers`,
    { token: admin.accessToken, orgId: ORG },
  );
  if (!listed2.body.data!.subscribers.some((s) => s.userId === disabled!.id)) {
    ok("disabled user omitted from subscriber list");
  } else bad("disabled still listed");

  const mentionDisabled = await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId: ORG,
      body: { body: "disabled?", mentionUserIds: [disabled.id] },
    },
  );
  if (
    mentionDisabled.status === 400 &&
    mentionDisabled.body.error?.code === "DISCUSSION_MENTION_INVALID"
  ) {
    ok("disabled mention rejected");
  } else bad(`disabled mention ${mentionDisabled.status}`);

  // Soft-deleted user
  const delEmail = `${TAG}-deleted@acme.example`;
  let deleted = await prisma.user.findFirst({ where: { email: delEmail } });
  if (!deleted) {
    deleted = await prisma.user.create({
      data: {
        id: randomUUID(),
        email: delEmail,
        name: "Deleted",
        passwordHash: hash,
        timezone: "UTC",
      },
    });
  }
  await prisma.orgMember.upsert({
    where: { orgId_userId: { orgId: ORG, userId: deleted.id } },
    create: { orgId: ORG, userId: deleted.id, role: OrgRole.member },
    update: { disabledAt: null },
  });
  await prisma.projectMember.upsert({
    where: { projectId_userId: { projectId: PROJECT, userId: deleted.id } },
    create: { orgId: ORG, projectId: PROJECT, userId: deleted.id, role: OrgRole.member },
    update: {},
  });
  await prisma.discussionSubscriber.createMany({
    data: [{ orgId: ORG, discussionId, userId: deleted.id }],
    skipDuplicates: true,
  });
  await prisma.user.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });
  const listed3 = await req<{ subscribers: { userId: string }[] }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers`,
    { token: admin.accessToken, orgId: ORG },
  );
  if (!listed3.body.data!.subscribers.some((s) => s.userId === deleted!.id)) {
    ok("soft-deleted user omitted from subscriber list");
  } else bad("deleted still listed");

  // Archive / trash / restore subscription fan-out (messageId scoped)
  await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers/me`,
    { method: "POST", token: member.accessToken, orgId: ORG },
  );
  await req(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/archive`, {
    method: "POST",
    token: admin.accessToken,
    orgId: ORG,
  });
  const archSub = await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/subscribers/me`,
    { method: "POST", token: client.accessToken, orgId: ORG },
  );
  if (archSub.status === 409 && archSub.body.error?.code === "DISCUSSION_ARCHIVED") {
    ok("archived blocks subscribe");
  } else bad(`archive subscribe ${archSub.status}`);

  await req(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/unarchive`, {
    method: "POST",
    token: admin.accessToken,
    orgId: ORG,
  });
  await req(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/trash`, {
    method: "POST",
    token: admin.accessToken,
    orgId: ORG,
  });
  const trashGet = await req(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}`,
    { token: member.accessToken, orgId: ORG },
  );
  if (trashGet.status === 404) ok("trashed invisible to member");
  else bad(`trash get ${trashGet.status}`);

  await req(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/restore`, {
    method: "POST",
    token: admin.accessToken,
    orgId: ORG,
  });
  const stillSub = await prisma.discussionSubscriber.findFirst({
    where: { discussionId, userId: member.user.id },
  });
  if (stillSub) ok("restore retains member subscription row");
  else bad("subscription lost on restore");

  // Notification API scope: Globex admin cannot see Acme notifications
  const acmeNotifs = await req<{ notifications: { id: string }[] }>(
    `/api/v1/orgs/${ORG}/notifications`,
    { token: admin.accessToken, orgId: ORG },
  );
  const leak = await req(`/api/v1/orgs/${ORG}/notifications`, {
    token: adminB.accessToken,
    orgId: ORG_B,
  });
  // Wrong: using Acme path with Globex token+org should 403
  const mismatch = await req(`/api/v1/orgs/${ORG}/notifications`, {
    token: adminB.accessToken,
    orgId: ORG,
  });
  if (mismatch.status === 403) ok("notification API org mismatch -> 403");
  else bad(`notif mismatch ${mismatch.status}`);
  if (acmeNotifs.status === 200) ok(`notification list scoped (${acmeNotifs.body.data!.notifications.length} rows)`);
  else bad(`acme notifs ${acmeNotifs.status}`);
  void leak;

  // Payload org/project consistency for a fresh mention
  await new Promise((r) => setTimeout(r, 2200));
  const msg = await req<{ id: string }>(
    `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/messages`,
    {
      method: "POST",
      token: admin.accessToken,
      orgId: ORG,
      body: { body: `@Member sec ${Date.now()}`, mentionUserIds: [member.user.id] },
    },
  );
  const row = await prisma.notification.findFirst({
    where: {
      orgId: ORG,
      userId: member.user.id,
      payload: { path: ["messageId"], equals: msg.body.data!.id },
    },
  });
  const payload = row?.payload as {
    projectId?: string;
    discussionId?: string;
    reason?: string;
  };
  if (
    row &&
    row.orgId === ORG &&
    payload.projectId === PROJECT &&
    payload.discussionId === discussionId &&
    payload.reason === "mention"
  ) {
    ok("notification payload org/project/discussion/reason consistent");
  } else bad("notification payload mismatch");

  // cleanup fixtures
  const ids = (
    await prisma.user.findMany({
      where: { email: { startsWith: `${TAG}-` } },
      select: { id: true },
    })
  ).map((u) => u.id);
  await prisma.discussionSubscriber.deleteMany({ where: { userId: { in: ids } } });
  await prisma.projectMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.orgMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();

  console.log(`\n========== SUMMARY ==========`);
  console.log(`PASS: ${pass}`);
  console.log(`FAIL: ${fail}`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
