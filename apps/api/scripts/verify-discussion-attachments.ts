/**
 * Attachment runtime verification - discussion message attachments against the
 * real API, Postgres and MinIO (R2 stand-in).
 * Run: npx tsx --env-file=.env scripts/verify-discussion-attachments.ts
 *
 * Every assertion is scoped to rows created by this run. Write routes share a
 * 30/min per-route limit keyed by IP, so requests are paced per route.
 */
import { OrgRole, PrismaClient } from "@prisma/client";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createClient } from "redis";
import { systemClock } from "../src/lib/crypto.js";
import { systemIdGenerator } from "../src/modules/attachments/attachments.service.js";
import { createPrismaDiscussionAttachmentsRepository } from "../src/modules/discussions/discussions.attachments.repository.js";
import { createPrismaDiscussionsRepository } from "../src/modules/discussions/discussions.repository.js";
import { DiscussionsService } from "../src/modules/discussions/discussions.service.js";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3010";
const PASS = seedPassword();
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };
type Att = {
  id: string;
  discussionId: string;
  messageId: string | null;
  uploadedByUserId: string;
  originalFilename: string;
  contentType: string;
  byteSize: number;
  createdAt: string;
};
type Msg = { id: string; body: string; attachments: Att[] };
type Init = {
  attachmentId: string;
  uploadUrl: string;
  requiredHeaders: Record<string, string>;
  expiresAt: string;
};
type User = { accessToken: string; user: { id: string } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

const hits = new Map<string, number[]>();
async function pace(bucket: string) {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 61_000);
  if (recent.length >= 20) {
    const wait = 61_500 - (now - recent[0]!);
    console.log(`  (pacing ${bucket} for ${Math.ceil(wait / 1000)}s)`);
    await sleep(wait);
  }
  hits.set(bucket, [...recent.filter((t) => Date.now() - t < 61_000), Date.now()]);
}

const leaks: string[] = [];
let requests = 0;
function scanForKey(path: string, body: unknown) {
  const text = JSON.stringify(body, (k, v) =>
    k === "uploadUrl" || k === "downloadUrl" || k === "url" ? undefined : v,
  );
  if (/r2Key|"key"|orgs\//.test(text)) leaks.push(path);
}

async function req<T>(
  path: string,
  opts: { method?: string; token?: string; orgId?: string; body?: unknown } = {},
): Promise<{ status: number; body: Envelope<T> }> {
  const method = opts.method ?? "GET";
  if (method !== "GET") await pace(`${method} ${path.split("?")[0]!.replace(UUID, ":id")}`);
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.orgId) headers["X-Org-Id"] = opts.orgId;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const send = () =>
    fetch(`${API}${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  let res = await send();
  for (let attempt = 0; res.status === 429 && attempt < 3; attempt += 1) {
    const wait = (Number(res.headers.get("retry-after") ?? "30") + 1) * 1000;
    console.log(`  (429 on ${method} ${path.replace(UUID, ":id")}; retrying in ${wait / 1000}s)`);
    await res.text();
    await sleep(wait);
    res = await send();
  }
  const body = (await res.json()) as Envelope<T>;
  requests += 1;
  scanForKey(path, body);
  return { status: res.status, body };
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

let passed = 0;
function ok(msg: string) {
  passed += 1;
  console.log(`PASS: ${msg}`);
}

async function login(email: string): Promise<User> {
  const res = await req<User>("/api/v1/auth/login", { method: "POST", body: { email, password: PASS } });
  assert(res.status === 200 && res.body.data, `login ${email} (${res.status})`);
  return res.body.data;
}

const s3 = new S3Client({
  region: process.env.R2_REGION ?? "us-east-1",
  endpoint: (process.env.R2_ENDPOINT ?? "http://127.0.0.1:9000").replace("localhost", "127.0.0.1"),
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? "",
  },
});
const BUCKET = process.env.R2_BUCKET ?? "pm-tool-dev";

async function objectSize(key: string): Promise<number | null> {
  try {
    const head = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
    return head.ContentLength ?? 0;
  } catch {
    return null;
  }
}

async function main() {
  const prisma = new PrismaClient();
  const redis = createClient({ url: process.env.REDIS_URL ?? "redis://127.0.0.1:6380" });
  await redis.connect();

  const admin = await login("admin-a@acme.example");
  const manager = await login("manager-a@acme.example");
  const member = await login("member-a@acme.example");
  const client = await login("client-a@acme.example");
  const adminB = await login("admin-b@globex.example");

  const orgs = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", { token: admin.accessToken });
  const orgId = orgs.body.data!.organizations[0]!.id;
  const projects = await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgId}/projects`, {
    token: admin.accessToken,
    orgId,
  });
  const projectId = projects.body.data!.projects[0]!.id;
  const project2Id = projects.body.data!.projects[1]?.id ?? null;
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
  const runId = Date.now();

  const topic = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `Attach Verify ${runId}` },
  });
  assert(topic.status === 201, `create topic ${topic.status}`);
  const topicId = topic.body.data!.id;
  const T = `${base}/${topicId}`;
  const priv = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `Attach Private ${runId}`, visibility: "private", participantUserIds: [member.user.id] },
  });
  assert(priv.status === 201, `private topic ${priv.status}`);
  const privId = priv.body.data!.id;
  const P = `${base}/${privId}`;
  const keyFor = (discussionId: string, attachmentId: string, filename: string) =>
    `orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/attachments/${attachmentId}/${filename}`;

  const lastEntry = await redis.xRevRange("pm.events", "+", "-", { COUNT: 1 });
  const streamStart = lastEntry[0]?.id ?? "0-0";
  const t0 = new Date();
  ok("fixtures: public + private topic");

  const initiate = (user: User, topicBase: string, filename: string, contentType: string, byteSize: number) =>
    req<Init>(`${topicBase}/attachments/uploads`, {
      method: "POST",
      token: user.accessToken,
      orgId,
      body: { filename, contentType, byteSize },
    });
  const complete = (user: User, topicBase: string, init: Init, filename: string, contentType: string, byteSize: number) =>
    req<Att>(`${topicBase}/attachments`, {
      method: "POST",
      token: user.accessToken,
      orgId,
      body: { attachmentId: init.attachmentId, filename, contentType, byteSize },
    });
  const putTo = (init: Init, bytes: Buffer) =>
    fetch(init.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": init.requiredHeaders["Content-Type"]! },
      body: bytes,
    });
  async function upload(user: User, topicBase: string, filename: string, contentType: string, bytes: Buffer) {
    const init = await initiate(user, topicBase, filename, contentType, bytes.length);
    assert(init.status === 201, `initiate ${filename} ${init.status} ${init.body.error?.code}`);
    const put = await putTo(init.body.data!, bytes);
    assert(put.ok, `PUT ${filename} ${put.status}`);
    const done = await complete(user, topicBase, init.body.data!, filename, contentType, bytes.length);
    assert(done.status === 201, `complete ${filename} ${done.status} ${done.body.error?.code}`);
    return done.body.data!;
  }
  const post = (user: User, path: string, body: string, attachmentIds?: string[]) =>
    req<Msg>(path, {
      method: "POST",
      token: user.accessToken,
      orgId,
      body: attachmentIds ? { body, attachmentIds } : { body },
    });
  const patch = (user: User, topicBase: string, messageId: string, body: Record<string, unknown>) =>
    req<Msg>(`${topicBase}/messages/${messageId}`, { method: "PATCH", token: user.accessToken, orgId, body });
  const del = (user: User, topicBase: string, attachmentId: string) =>
    req<{ id: string }>(`${topicBase}/attachments/${attachmentId}`, {
      method: "DELETE",
      token: user.accessToken,
      orgId,
    });
  const download = (user: User, topicBase: string, attachmentId: string) =>
    req<{ id: string; downloadUrl: string; expiresAt: string }>(
      `${topicBase}/attachments/${attachmentId}/download`,
      { token: user.accessToken, orgId },
    );
  const urls = (user: User, topicBase: string, ids: string[]) =>
    req<{ urls: { id: string; url: string }[] }>(`${topicBase}/attachments/urls?ids=${ids.join(",")}`, {
      token: user.accessToken,
      orgId,
    });

  // ---- 1. Declared type / size validation (before any storage write) ----
  const svg = await initiate(member, T, "x.svg", "image/svg+xml", 100);
  const huge = await initiate(member, T, "x.png", "image/png", 25 * 1024 * 1024 + 1);
  const zero = await initiate(member, T, "x.png", "image/png", 0);
  assert(svg.status === 400 && svg.body.error?.code === "VALIDATION_ERROR", `svg ${svg.status}`);
  assert(huge.status === 400 && huge.body.error?.code === "VALIDATION_ERROR", `25MiB+1 ${huge.status}`);
  assert(zero.status === 400, `0 bytes ${zero.status}`);
  ok("initiate rejects disallowed type (svg), 25 MiB + 1 and empty files with 400 VALIDATION_ERROR");

  // ---- 2. Upload-init shape: no storage key ----
  const init = await initiate(member, T, "pixel.png", "image/png", PNG.length);
  assert(init.status === 201, `initiate ${init.status}`);
  const fields = Object.keys(init.body.data!).sort().join(",");
  assert(fields === "attachmentId,expiresAt,requiredHeaders,uploadUrl", `init fields: ${fields}`);
  assert(
    JSON.stringify(init.body.data!.requiredHeaders) ===
      JSON.stringify({ "Content-Type": "image/png", "Content-Length": String(PNG.length) }),
    "required headers",
  );
  const uploadHost = new URL(init.body.data!.uploadUrl);
  assert(!/r2\.dev/.test(uploadHost.host) && /X-Amz-Signature=/.test(init.body.data!.uploadUrl), "presigned, not public");
  ok(`upload-init returns only {${fields}} (presigned PUT to ${uploadHost.host}, no key field)`);

  // ---- 3. Server-side verification: incomplete / size / content ----
  const incomplete = await complete(member, T, init.body.data!, "pixel.png", "image/png", PNG.length);
  assert(
    incomplete.status === 400 && incomplete.body.error?.code === "ATTACHMENT_UPLOAD_INCOMPLETE",
    `complete before PUT ${incomplete.status} ${incomplete.body.error?.code}`,
  );
  const wrongLen = await putTo(init.body.data!, Buffer.concat([PNG, Buffer.alloc(32)]));
  assert(!wrongLen.ok, `presigned PUT with wrong length must fail at storage (${wrongLen.status})`);

  const sizeInit = await initiate(member, T, "size.png", "image/png", PNG.length);
  const bypassBytes = Buffer.concat([PNG, Buffer.alloc(10)]);
  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: keyFor(topicId, sizeInit.body.data!.attachmentId, "size.png"),
      Body: bypassBytes,
      ContentType: "image/png",
    }),
  );
  const sizeDone = await complete(member, T, sizeInit.body.data!, "size.png", "image/png", PNG.length);
  assert(
    sizeDone.status === 400 && sizeDone.body.error?.code === "ATTACHMENT_TYPE_MISMATCH",
    `size mismatch ${sizeDone.status} ${sizeDone.body.error?.code}`,
  );

  const fake = Buffer.alloc(PNG.length, "A");
  const sniffInit = await initiate(member, T, "fake.png", "image/png", fake.length);
  const sniffPut = await putTo(sniffInit.body.data!, fake);
  assert(sniffPut.ok, `sniff PUT ${sniffPut.status}`);
  const sniffDone = await complete(member, T, sniffInit.body.data!, "fake.png", "image/png", fake.length);
  assert(
    sniffDone.status === 400 && sniffDone.body.error?.code === "ATTACHMENT_TYPE_MISMATCH",
    `content sniff ${sniffDone.status} ${sniffDone.body.error?.code}`,
  );
  const rejectedRows = await prisma.discussionMessageAttachment.count({
    where: {
      id: {
        in: [init.body.data!.attachmentId, sizeInit.body.data!.attachmentId, sniffInit.body.data!.attachmentId],
      },
    },
  });
  assert(rejectedRows === 0, `rejected uploads created rows (${rejectedRows})`);
  ok("complete: 400 ATTACHMENT_UPLOAD_INCOMPLETE before PUT; storage refuses wrong-length presigned PUT; out-of-band wrong size and text-as-PNG -> 400 ATTACHMENT_TYPE_MISMATCH; no rows");

  // ---- 4. Happy direct upload (member) ----
  const a = await upload(member, T, "pixel.png", "image/png", PNG);
  const aRow = await prisma.discussionMessageAttachment.findUniqueOrThrow({ where: { id: a.id } });
  assert(a.messageId === null && a.uploadedByUserId === member.user.id && a.byteSize === PNG.length, "draft metadata");
  assert(aRow.r2Key === keyFor(topicId, a.id, "pixel.png"), `key layout ${aRow.r2Key}`);
  assert((await objectSize(aRow.r2Key)) === PNG.length, "object in MinIO with exact size");
  const again = await req<Att>(`${T}/attachments`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { attachmentId: a.id, filename: "pixel.png", contentType: "image/png", byteSize: PNG.length },
  });
  const stolen = await req<Att>(`${T}/attachments`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { attachmentId: a.id, filename: "pixel.png", contentType: "image/png", byteSize: PNG.length },
  });
  assert(again.status === 201 && again.body.data!.id === a.id, `idempotent complete ${again.status}`);
  assert(stolen.status === 404, `other user's complete ${stolen.status}`);
  const createdAudit = await prisma.auditLog.findFirst({
    where: { action: "discussion_attachment.created", resourceId: a.id },
  });
  assert(createdAudit && !JSON.stringify(createdAudit.metadata).includes("orgs/"), "created audit without key");
  ok(`direct upload -> MinIO object ${PNG.length} B at orgs/{org}/projects/{project}/discussions/{topic}/attachments/{id}/pixel.png; idempotent complete; other user 404; audit has no key`);

  // ---- 5. Attachment-only message + empty message rule ----
  const empty = await post(member, `${T}/messages`, "");
  assert(empty.status === 400 && empty.body.error?.code === "VALIDATION_ERROR", `empty message ${empty.status}`);
  const fileOnly = await post(member, `${T}/messages`, "", [a.id]);
  assert(fileOnly.status === 201, `attachment-only ${fileOnly.status} ${fileOnly.body.error?.code}`);
  const fileOnlyId = fileOnly.body.data!.id;
  assert(fileOnly.body.data!.body === "" && fileOnly.body.data!.attachments.map((x) => x.id).join() === a.id, "linked");
  const dl = await download(client, T, a.id);
  assert(dl.status === 200, `client download ${dl.status}`);
  const fetched = await fetch(dl.body.data!.downloadUrl);
  const fetchedBytes = Buffer.from(await fetched.arrayBuffer());
  assert(fetched.ok && fetchedBytes.equals(PNG), "download bytes match upload");
  assert(fetched.headers.get("content-type") === "image/png", `served type ${fetched.headers.get("content-type")}`);
  ok("empty message 400; attachment-only top-level message 201 (body ''); presigned GET returns the exact bytes as image/png");

  // ---- 6. Reply linking + link refusals ----
  const p1 = await upload(admin, T, "brief.pdf", "application/pdf", PDF);
  const root = await post(admin, `${T}/messages`, `Attach root ${runId}`, [p1.id]);
  assert(root.status === 201 && root.body.data!.attachments.length === 1, `root ${root.status}`);
  const rootId = root.body.data!.id;
  const r1 = await upload(member, T, "r1.png", "image/png", PNG);
  const r2 = await upload(member, T, "r2.pdf", "application/pdf", PDF);
  const replyOnly = await post(member, `${T}/messages/${rootId}/replies`, "", [r1.id, r2.id]);
  assert(replyOnly.status === 201 && replyOnly.body.data!.attachments.length === 2, `reply ${replyOnly.status}`);
  const replyId = replyOnly.body.data!.id;
  const replies = await req<{ messages: Msg[] }>(`${T}/messages/${rootId}/replies`, {
    token: client.accessToken,
    orgId,
  });
  assert(replies.body.data!.messages.find((m) => m.id === replyId)!.attachments.length === 2, "replies list files");

  const adminDraft = await upload(admin, T, "admin.png", "image/png", PNG);
  const useOthers = await post(member, `${T}/messages`, "steal", [adminDraft.id]);
  const reuseLinked = await post(member, `${T}/messages`, "reuse", [a.id]);
  const privDraft = await upload(member, P, "priv-draft.png", "image/png", PNG);
  const crossTopic = await post(member, `${T}/messages`, "cross", [privDraft.id]);
  for (const [label, res] of [
    ["other user's draft", useOthers],
    ["already-linked file", reuseLinked],
    ["draft from another topic", crossTopic],
  ] as const) {
    assert(
      res.status === 400 && res.body.error?.code === "DISCUSSION_ATTACHMENT_INVALID",
      `${label}: ${res.status} ${res.body.error?.code}`,
    );
  }
  const stillDraft = await prisma.discussionMessageAttachment.findUniqueOrThrow({ where: { id: adminDraft.id } });
  assert(stillDraft.messageId === null, "refused link left draft untouched");
  ok("attachment-only reply 201 with 2 files; refusing other user's draft / already linked / other topic -> 400 DISCUSSION_ATTACHMENT_INVALID");

  // ---- 7. Draft ownership ----
  const memberDelDraft = await del(member, T, adminDraft.id);
  const memberDlDraft = await download(member, T, adminDraft.id);
  const adminUrlsDraft = await urls(admin, T, [adminDraft.id, a.id]);
  assert(memberDelDraft.status === 404 && memberDlDraft.status === 404, "drafts invisible to others");
  assert(adminUrlsDraft.body.data!.urls.map((u) => u.id).join() === a.id, "URL batch omits drafts");
  const adminDraftKey = stillDraft.r2Key;
  const adminDelDraft = await del(admin, T, adminDraft.id);
  assert(adminDelDraft.status === 200, `owner deletes draft ${adminDelDraft.status}`);
  assert((await objectSize(adminDraftKey)) === null, "draft object removed from MinIO");
  assert(!(await prisma.discussionMessageAttachment.findUnique({ where: { id: adminDraft.id } })), "draft row gone");
  ok("draft: other user DELETE/download 404, URL batch omits drafts (even for owner), owner DELETE 200 removes row + object");

  // ---- 8. Edit add/remove + posted-file delete permissions ----
  const m1 = await upload(member, T, "m1.png", "image/png", PNG);
  const m2 = await upload(member, T, "m2.png", "image/png", PNG);
  const msg = await post(member, `${T}/messages`, "with files", [m1.id, m2.id]);
  const msgId = msg.body.data!.id;
  const mgrDraft = await upload(manager, T, "mgr.png", "image/png", PNG);
  const modFiles = await patch(manager, T, msgId, { body: "moderated", attachmentIds: [mgrDraft.id] });
  assert(modFiles.status === 403, `moderator attachment edit ${modFiles.status}`);
  const modText = await patch(manager, T, msgId, { body: "moderated" });
  assert(modText.status === 200 && modText.body.data!.attachments.length === 2, `moderator text edit ${modText.status}`);
  await del(manager, T, mgrDraft.id);

  const m3 = await upload(member, T, "m3.pdf", "application/pdf", PDF);
  const m1Key = keyFor(topicId, m1.id, "m1.png");
  const edit = await patch(member, T, msgId, { body: "edited", attachmentIds: [m3.id], removeAttachmentIds: [m1.id] });
  assert(edit.status === 200, `author edit ${edit.status} ${edit.body.error?.code}`);
  assert(
    edit.body.data!.attachments.map((x) => x.id).sort().join() === [m2.id, m3.id].sort().join(),
    "edit result has m2 + m3",
  );
  assert((await objectSize(m1Key)) === null, "removed file's object deleted");

  const clientDel = await del(client, T, m2.id);
  assert(clientDel.status === 403, `client deletes member's file ${clientDel.status}`);
  const mgrDel = await del(manager, T, m2.id);
  assert(mgrDel.status === 200, `moderator delete ${mgrDel.status}`);
  assert((await objectSize(keyFor(topicId, m2.id, "m2.png"))) === null, "moderator delete removed object");
  const authorDel = await del(member, T, m3.id);
  assert(authorDel.status === 200, `author delete ${authorDel.status}`);

  const lastDel = await del(member, T, a.id);
  const lastPatch = await patch(member, T, fileOnlyId, { body: "", removeAttachmentIds: [a.id] });
  assert(
    lastDel.status === 409 && lastDel.body.error?.code === "DISCUSSION_MESSAGE_EMPTY",
    `last file delete ${lastDel.status} ${lastDel.body.error?.code}`,
  );
  assert(
    lastPatch.status === 409 && lastPatch.body.error?.code === "DISCUSSION_MESSAGE_EMPTY",
    `last file patch ${lastPatch.status} ${lastPatch.body.error?.code}`,
  );
  assert((await objectSize(aRow.r2Key)) === PNG.length, "blocked removal kept the object");

  const c1 = await upload(client, T, "client.png", "image/png", PNG);
  const clientMsg = await post(client, `${T}/messages`, "client note", [c1.id]);
  assert(clientMsg.status === 201, `client post with file ${clientMsg.status}`);
  const clientOwnDel = await del(client, T, c1.id);
  assert(clientOwnDel.status === 200, `client deletes own file ${clientOwnDel.status}`);
  const deletedAudits = await prisma.auditLog.count({
    where: { action: "discussion_attachment.deleted", createdAt: { gte: t0 } },
  });
  assert(deletedAudits >= 5, `delete audits ${deletedAudits}`);
  ok("moderator: file edit 403, text edit 200; author add+remove 200 (object deleted); client on member file 403; moderator/author/client-own delete 200; last file of empty message -> 409 DISCUSSION_MESSAGE_EMPTY (delete + patch)");

  // ---- 9. Ten-file cap ----
  const eleven = await post(member, `${T}/messages`, "too many", Array.from({ length: 11 }, () => a.id));
  assert(eleven.status === 400 && eleven.body.error?.code === "VALIDATION_ERROR", `11 ids ${eleven.status}`);
  const tenIds: string[] = [];
  for (let i = 0; i < 10; i += 1) tenIds.push((await upload(member, T, `cap${i}.png`, "image/png", PNG)).id);
  const ten = await post(member, `${T}/messages`, "ten files", tenIds);
  assert(ten.status === 201 && ten.body.data!.attachments.length === 10, `10 files ${ten.status}`);
  const eleventh = await upload(member, T, "cap10.png", "image/png", PNG);
  const over = await patch(member, T, ten.body.data!.id, { body: "ten files", attachmentIds: [eleventh.id] });
  assert(
    over.status === 400 && over.body.error?.code === "DISCUSSION_ATTACHMENT_LIMIT",
    `11th via edit ${over.status} ${over.body.error?.code}`,
  );
  const eleventhRow = await prisma.discussionMessageAttachment.findUniqueOrThrow({ where: { id: eleventh.id } });
  assert(eleventhRow.messageId === null, "rejected 11th stays a draft");
  await del(member, T, eleventh.id);
  ok("cap: 11 ids -> 400 VALIDATION_ERROR; 10 files 201; 11th via edit -> 400 DISCUSSION_ATTACHMENT_LIMIT (rolled back)");

  // ---- 10. Private-topic isolation ----
  const privMsg = await post(member, `${P}/messages`, "private file", [privDraft.id]);
  assert(privMsg.status === 201, `private post ${privMsg.status}`);
  const outsider = [
    await initiate(client, P, "x.png", "image/png", PNG.length),
    await urls(client, P, [privDraft.id]),
    await download(client, P, privDraft.id),
    await del(client, P, privDraft.id),
    await req(`${P}/messages`, { token: client.accessToken, orgId }),
  ];
  for (const res of outsider) {
    assert(res.status === 404 && res.body.error?.code === "DISCUSSION_NOT_FOUND", `non-participant ${res.status}`);
  }
  const participantDl = await download(member, P, privDraft.id);
  assert(participantDl.status === 200, `participant download ${participantDl.status}`);
  const wrongTopic = await download(member, P, a.id);
  const wrongTopicUrls = await urls(member, P, [a.id, privDraft.id]);
  assert(wrongTopic.status === 404 && wrongTopic.body.error?.code === "DISCUSSION_ATTACHMENT_NOT_FOUND", "id from other topic");
  assert(wrongTopicUrls.body.data!.urls.map((u) => u.id).join() === privDraft.id, "URL batch scoped to topic");
  ok("private topic: non-participant initiate/urls/download/delete/list -> 404 DISCUSSION_NOT_FOUND; participant 200; public-topic id via private path -> 404");

  // ---- 11. Cross-org / cross-project ----
  const crossOrg = [
    await req(`${T}/attachments/uploads`, {
      method: "POST",
      token: adminB.accessToken,
      orgId,
      body: { filename: "x.png", contentType: "image/png", byteSize: PNG.length },
    }),
    await req(`${T}/attachments/urls?ids=${a.id}`, { token: adminB.accessToken, orgId }),
    await req(`${T}/attachments/${a.id}/download`, { token: adminB.accessToken, orgId }),
    await req(`${T}/attachments/${a.id}`, { method: "DELETE", token: adminB.accessToken, orgId }),
  ];
  for (const res of crossOrg) assert(res.status === 403, `cross-org ${res.status}`);
  const orgsB = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", { token: adminB.accessToken });
  const orgBId = orgsB.body.data!.organizations[0]!.id;
  const projectsB = await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgBId}/projects`, {
    token: adminB.accessToken,
    orgId: orgBId,
  });
  const baseB = `/api/v1/orgs/${orgBId}/projects/${projectsB.body.data!.projects[0]!.id}/discussions`;
  const topicB = await req<{ id: string }>(baseB, {
    method: "POST",
    token: adminB.accessToken,
    orgId: orgBId,
    body: { title: `Attach B ${runId}` },
  });
  const guessed = await req(`${baseB}/${topicB.body.data!.id}/attachments/${a.id}/download`, {
    token: adminB.accessToken,
    orgId: orgBId,
  });
  const guessedUrls = await req<{ urls: unknown[] }>(
    `${baseB}/${topicB.body.data!.id}/attachments/urls?ids=${a.id}`,
    { token: adminB.accessToken, orgId: orgBId },
  );
  assert(guessed.status === 404 && guessedUrls.body.data!.urls.length === 0, "org B guessing org A id");
  let crossProject = "skipped (only one project in org A)";
  if (project2Id) {
    const p2 = `/api/v1/orgs/${orgId}/projects/${project2Id}/discussions/${topicId}`;
    const cp = [
      await req(`${p2}/attachments/${a.id}/download`, { token: admin.accessToken, orgId }),
      await req(`${p2}/attachments/urls?ids=${a.id}`, { token: admin.accessToken, orgId }),
      await req(`${p2}/attachments/${a.id}`, { method: "DELETE", token: admin.accessToken, orgId }),
    ];
    for (const res of cp) {
      assert(res.status === 404 && res.body.error?.code === "DISCUSSION_NOT_FOUND", `cross-project ${res.status}`);
    }
    crossProject = "404 DISCUSSION_NOT_FOUND";
  }
  ok(`cross-org: org B admin on org A paths -> 403 (4 routes); org A id guessed inside org B -> 404 / empty batch; cross-project -> ${crossProject}`);

  // ---- 12. Archive / trash ----
  await req(`${T}/archive`, { method: "POST", token: admin.accessToken, orgId });
  const archInit = await initiate(member, T, "x.png", "image/png", PNG.length);
  const archDel = await del(member, T, r1.id);
  const archPatch = await patch(member, T, replyId, { body: "x", removeAttachmentIds: [r1.id] });
  const archRead = await download(member, T, r1.id);
  assert(archInit.status === 409 && archInit.body.error?.code === "DISCUSSION_ARCHIVED", `archived init ${archInit.status}`);
  assert(archDel.status === 409 && archDel.body.error?.code === "DISCUSSION_ARCHIVED", `archived delete ${archDel.status}`);
  assert(archPatch.status === 409, `archived patch ${archPatch.status}`);
  assert(archRead.status === 200, `archived read ${archRead.status}`);
  await req(`${T}/unarchive`, { method: "POST", token: admin.accessToken, orgId });
  await req(`${T}/trash`, { method: "POST", token: admin.accessToken, orgId });
  const trashInit = await initiate(admin, T, "x.png", "image/png", PNG.length);
  const trashDel = await del(admin, T, r1.id);
  const trashAdminRead = await download(admin, T, r1.id);
  const trashMemberRead = await download(member, T, r1.id);
  assert(trashInit.status === 409 && trashInit.body.error?.code === "DISCUSSION_TRASHED", `trashed init ${trashInit.status}`);
  assert(trashDel.status === 409 && trashDel.body.error?.code === "DISCUSSION_TRASHED", `trashed delete ${trashDel.status}`);
  assert(trashAdminRead.status === 200 && trashMemberRead.status === 404, "trashed reads: admin only");
  await req(`${T}/restore`, { method: "POST", token: admin.accessToken, orgId });
  assert((await objectSize(keyFor(topicId, r1.id, "r1.png"))) === PNG.length, "blocked deletes kept the object");
  ok("archived: initiate/delete/patch 409 DISCUSSION_ARCHIVED, read 200; trashed: initiate/delete 409 DISCUSSION_TRASHED, admin read 200, member 404");

  // ---- 13. N+1: real service + Prisma repositories, counting SQL statements ----
  const listed = await req<{ messages: Msg[] }>(`${T}/messages?limit=50`, { token: member.accessToken, orgId });
  const withFiles = listed.body.data!.messages.filter((m) => m.attachments.length > 0);
  const filesOnPage = withFiles.reduce((n, m) => n + m.attachments.length, 0);
  const logged = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  const sqls: string[] = [];
  logged.$on("query", (e) => sqls.push(e.query));
  const service = new DiscussionsService(
    createPrismaDiscussionsRepository(logged),
    { publish: async () => undefined } as never,
    systemClock,
    {} as never,
    {
      repo: createPrismaDiscussionAttachmentsRepository(logged),
      store: {} as never,
      ids: systemIdGenerator,
      config: { r2PresignPutExpiresIn: "15m", r2PresignGetExpiresIn: "5m" },
    },
  );
  const actor = { orgId, projectId, userId: member.user.id, role: OrgRole.member };
  const touches = () => sqls.filter((s) => s.includes('"discussion_message_attachments"')).length;
  sqls.length = 0;
  const svcPage = await service.listMessages(actor, topicId, { limit: 50 });
  const listTotal = sqls.length;
  const listAtt = touches();
  sqls.length = 0;
  await service.listReplies(actor, topicId, rootId, { limit: 50 });
  const repliesTotal = sqls.length;
  const repliesAtt = touches();
  await logged.$disconnect();
  assert(svcPage.messages.length === listed.body.data!.messages.length, "service page matches API page");
  assert(listAtt === 1, `listMessages issued ${listAtt} attachment queries`);
  assert(repliesAtt === 1, `listReplies issued ${repliesAtt} attachment queries`);
  ok(`no N+1: listMessages (${svcPage.messages.length} messages, ${withFiles.length} with ${filesOnPage} files) = ${listTotal} SQL statements, ${listAtt} on discussion_message_attachments; listReplies = ${repliesTotal} statements, ${repliesAtt} on attachments`);

  // ---- 14. EXPLAIN (real ids) ----
  const pageIds = listed.body.data!.messages.map((m) => m.id);
  const listSql = `SELECT * FROM discussion_message_attachments
    WHERE org_id = $1::uuid AND discussion_id = $2::uuid AND message_id = ANY($3::uuid[])
    ORDER BY created_at, id`;
  const draftSql = `SELECT id FROM discussion_message_attachments
    WHERE id = ANY($1::uuid[]) AND org_id = $2::uuid AND discussion_id = $3::uuid
      AND uploaded_by_user_id = $4::uuid AND message_id IS NULL`;
  const treeSql = `SELECT a.id, a.r2_key FROM discussion_message_attachments a
    JOIN discussion_messages m ON m.id = a.message_id
    WHERE a.org_id = $1::uuid AND a.discussion_id = $2::uuid AND (m.id = $3::uuid OR m.parent_message_id = $3::uuid)`;
  const printPlan = (label: string, rows: { "QUERY PLAN": string }[]) => {
    console.log(`  --- ${label}`);
    for (const r of rows) console.log(`    ${r["QUERY PLAN"]}`);
  };
  const plans = await prisma.$transaction(async (tx) => {
    const run = (sql: string, ...args: unknown[]) =>
      tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN ANALYZE ${sql}`, ...args);
    const dflt = {
      list: await run(listSql, orgId, topicId, pageIds),
      draft: await run(draftSql, [r1.id], orgId, topicId, member.user.id),
      tree: await run(treeSql, orgId, topicId, rootId),
    };
    await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
    const forced = {
      list: await run(listSql, orgId, topicId, pageIds),
      draft: await run(draftSql, [r1.id], orgId, topicId, member.user.id),
      tree: await run(treeSql, orgId, topicId, rootId),
    };
    return { dflt, forced };
  });
  printPlan("listForMessages (planner default)", plans.dflt.list);
  printPlan("listForMessages (enable_seqscan=off)", plans.forced.list);
  printPlan("draft link lookup (planner default)", plans.dflt.draft);
  printPlan("draft link lookup (enable_seqscan=off)", plans.forced.draft);
  printPlan("message-tree cleanup lookup (enable_seqscan=off)", plans.forced.tree);
  const forcedText = (rows: { "QUERY PLAN": string }[]) => rows.map((r) => r["QUERY PLAN"]).join("\n");
  const indexName = (rows: { "QUERY PLAN": string }[]) =>
    /(?:Index Scan using|Bitmap Index Scan on|Index Only Scan using) (\S+)/.exec(forcedText(rows))?.[1] ?? "none";
  assert(/Index|Bitmap/.test(forcedText(plans.forced.list)), "list index-backed");
  assert(/Index|Bitmap/.test(forcedText(plans.forced.draft)), "draft lookup index-backed");
  assert(/Index|Bitmap/.test(forcedText(plans.forced.tree)), "tree lookup index-backed");
  ok(`EXPLAIN (seq scans off; table has ${await prisma.discussionMessageAttachment.count()} rows so default plans seq-scan): list -> ${indexName(plans.forced.list)}; draft link -> ${indexName(plans.forced.draft)}; tree cleanup -> ${indexName(plans.forced.tree)}`);

  // ---- 15. Parent delete removes reply attachments (rows + objects) ----
  const treeKeys = [keyFor(topicId, p1.id, "brief.pdf"), keyFor(topicId, r1.id, "r1.png"), keyFor(topicId, r2.id, "r2.pdf")];
  for (const key of treeKeys) assert((await objectSize(key)) !== null, `object exists before delete: ${key}`);
  const delRoot = await req(`${T}/messages/${rootId}`, { method: "DELETE", token: admin.accessToken, orgId });
  assert(delRoot.status === 200, `delete root ${delRoot.status}`);
  const treeRows = await prisma.discussionMessageAttachment.count({ where: { id: { in: [p1.id, r1.id, r2.id] } } });
  assert(treeRows === 0, `tree rows left ${treeRows}`);
  for (const key of treeKeys) assert((await objectSize(key)) === null, `object left after parent delete: ${key}`);
  const delAudit = await prisma.auditLog.findFirst({
    where: { action: "discussion_message.deleted", resourceId: rootId },
  });
  const delMeta = (delAudit?.metadata ?? {}) as { deletedAttachmentCount?: number };
  assert(delMeta.deletedAttachmentCount === 3, `deletedAttachmentCount ${delMeta.deletedAttachmentCount}`);
  ok("parent delete: root + reply attachment rows gone (3), all 3 MinIO objects deleted, audit deletedAttachmentCount=3");

  // ---- 16. No new realtime/notification side effects, no key leakage ----
  const entries = await redis.xRange("pm.events", streamStart === "0-0" ? "-" : `(${streamStart}`, "+");
  const raw = entries.map((e) => JSON.stringify(e.message)).join("\n");
  assert(!/attachment/i.test(raw), "no attachment data or event types in pm.events");
  const types = [
    ...new Set(entries.map((e) => (JSON.parse(e.message.data ?? "{}") as { name?: string }).name ?? "?")),
  ].sort();
  const notifTypes = await prisma.notification.groupBy({ by: ["type"], where: { createdAt: { gte: t0 } } });
  assert(notifTypes.every((n) => !/attachment/i.test(String(n.type))), "no attachment notifications");
  assert(leaks.length === 0, `storage key leaked in: ${leaks.join(", ")}`);
  ok(`side effects: ${entries.length} pm.events entries, types [${types.join(", ")}] (pre-existing only); notification types [${notifTypes.map((n) => n.type).join(", ")}]; ${requests} API responses scanned, 0 contained r2Key/key/orgs/`);

  await redis.quit();
  console.log("\n========== SUMMARY ==========");
  console.log(`All attachment runtime checks passed (${passed} groups).`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
