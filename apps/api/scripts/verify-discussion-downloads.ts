/**
 * Download runtime verification - attachment preview/download behavior against
 * the real API, Postgres and MinIO (R2 stand-in).
 * Run: npx tsx --env-file=.env scripts/verify-discussion-downloads.ts
 *
 * Real expiry is exercised when the API runs with a short GET lifetime
 * (e.g. R2_PRESIGN_GET_EXPIRES_IN=20s); with the default 5m it is reported as skipped.
 * Every assertion is scoped to rows created by this run.
 */
import { OrgRole, PrismaClient } from "@prisma/client";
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
type Att = { id: string; originalFilename: string; contentType: string; byteSize: number };
type Msg = { id: string; attachments: Att[] };
type Init = { attachmentId: string; uploadUrl: string; requiredHeaders: Record<string, string> };
type User = { accessToken: string; user: { id: string } };
type Dl = { id: string; downloadUrl: string; expiresAt: string };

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
    fetch(`${API}${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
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

/** Fetch a presigned URL the way a browser would follow it. */
async function follow(url: string) {
  const res = await fetch(url);
  const bytes = Buffer.from(await res.arrayBuffer());
  return {
    status: res.status,
    bytes,
    disposition: res.headers.get("content-disposition"),
    contentType: res.headers.get("content-type"),
  };
}

async function main() {
  const prisma = new PrismaClient();
  const redis = createClient({ url: process.env.REDIS_URL ?? "redis://127.0.0.1:6380" });
  await redis.connect();

  const admin = await login("admin-a@acme.example");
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

  const mkTopic = async (title: string, extra: Record<string, unknown> = {}) => {
    const res = await req<{ id: string }>(base, { method: "POST", token: admin.accessToken, orgId, body: { title, ...extra } });
    assert(res.status === 201, `create topic ${res.status}`);
    return res.body.data!.id;
  };
  const topicId = await mkTopic(`Download Verify ${runId}`);
  const T = `${base}/${topicId}`;
  const privId = await mkTopic(`Download Private ${runId}`, { visibility: "private", participantUserIds: [member.user.id] });
  const P = `${base}/${privId}`;

  const lastEntry = await redis.xRevRange("pm.events", "+", "-", { COUNT: 1 });
  const streamStart = lastEntry[0]?.id ?? "0-0";
  const t0 = new Date();

  async function upload(user: User, topicBase: string, filename: string, contentType: string, bytes: Buffer) {
    const init = await req<Init>(`${topicBase}/attachments/uploads`, {
      method: "POST",
      token: user.accessToken,
      orgId,
      body: { filename, contentType, byteSize: bytes.length },
    });
    assert(init.status === 201, `initiate ${filename} ${init.status} ${init.body.error?.code}`);
    const put = await fetch(init.body.data!.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": init.body.data!.requiredHeaders["Content-Type"]! },
      body: bytes,
    });
    assert(put.ok, `PUT ${filename} ${put.status}`);
    const done = await req<Att>(`${topicBase}/attachments`, {
      method: "POST",
      token: user.accessToken,
      orgId,
      body: { attachmentId: init.body.data!.attachmentId, filename, contentType, byteSize: bytes.length },
    });
    assert(done.status === 201, `complete ${filename} ${done.status} ${done.body.error?.code}`);
    return done.body.data!;
  }
  const post = (user: User, path: string, body: string, attachmentIds: string[]) =>
    req<Msg>(path, { method: "POST", token: user.accessToken, orgId, body: { body, attachmentIds } });
  const download = (user: User, topicBase: string, id: string, query = "") =>
    req<Dl>(`${topicBase}/attachments/${id}/download${query}`, { token: user.accessToken, orgId });
  const urls = (user: User, topicBase: string, ids: string[]) =>
    req<{ urls: { id: string; url: string; expiresAt: string }[] }>(`${topicBase}/attachments/urls?ids=${ids.join(",")}`, {
      token: user.accessToken,
      orgId,
    });

  // ---- Fixtures: a message with 3 images + 1 PDF, and a reply with an image ----
  const imgs = [
    await upload(member, T, "shot one.png", "image/png", PNG),
    await upload(member, T, "shot-two.png", "image/png", PNG),
    await upload(member, T, "shot_three.png", "image/png", PNG),
  ];
  const pdf = await upload(member, T, "Q3 report (final).pdf", "application/pdf", PDF);
  const root = await post(member, `${T}/messages`, "files", [...imgs.map((i) => i.id), pdf.id]);
  assert(root.status === 201 && root.body.data!.attachments.length === 4, `root post ${root.status}`);
  const replyImg = await upload(client, T, "client reply.png", "image/png", PNG);
  const reply = await post(client, `${T}/messages/${root.body.data!.id}/replies`, "", [replyImg.id]);
  assert(reply.status === 201, `client attachment-only reply ${reply.status} ${reply.body.error?.code}`);
  assert(pdf.originalFilename === "Q3_report_final_.pdf", `stored name ${pdf.originalFilename}`);
  ok(`fixtures: message with 3 images + PDF "${pdf.originalFilename}"; client attachment-only reply with an image`);

  // ---- 1. Default / inline behavior ----
  for (const query of ["", "?disposition=inline"]) {
    const res = await download(member, T, pdf.id, query);
    assert(res.status === 200, `inline ${query} ${res.status}`);
    assert(Object.keys(res.body.data!).sort().join() === "downloadUrl,expiresAt,id", "inline fields");
    assert(!/response-content-disposition/i.test(res.body.data!.downloadUrl), "inline URL has no disposition override");
    const got = await follow(res.body.data!.downloadUrl);
    assert(got.status === 200 && got.bytes.equals(PDF), `inline fetch ${got.status}`);
    assert(!got.disposition || !/^attachment/i.test(got.disposition), `inline disposition ${got.disposition}`);
    assert(got.contentType === "application/pdf", `inline type ${got.contentType}`);
  }
  ok("default and ?disposition=inline: no disposition override in the URL; storage serves exact PDF bytes as application/pdf, not as attachment (open-in-tab)");

  // ---- 2. attachment: original filename via signed Content-Disposition ----
  const expected = (name: string) => `attachment; filename="${name}"; filename*=UTF-8''${name}`;
  const savePdf = await download(member, T, pdf.id, "?disposition=attachment");
  assert(savePdf.status === 200, `attachment ${savePdf.status}`);
  assert(Object.keys(savePdf.body.data!).sort().join() === "downloadUrl,expiresAt,id", "attachment fields");
  const gotPdf = await follow(savePdf.body.data!.downloadUrl);
  assert(gotPdf.status === 200 && gotPdf.bytes.equals(PDF), `attachment fetch ${gotPdf.status}`);
  assert(gotPdf.disposition === expected(pdf.originalFilename), `pdf disposition ${gotPdf.disposition}`);
  assert(gotPdf.contentType === "application/pdf", `pdf type ${gotPdf.contentType}`);
  const saveImg = await download(client, T, imgs[0]!.id, "?disposition=attachment");
  const gotImg = await follow(saveImg.body.data!.downloadUrl);
  assert(gotImg.status === 200 && gotImg.bytes.equals(PNG), `image attachment ${gotImg.status}`);
  assert(gotImg.disposition === expected(imgs[0]!.originalFilename), `image disposition ${gotImg.disposition}`);
  assert(gotImg.contentType === "image/png", `image type ${gotImg.contentType}`);
  ok(`?disposition=attachment: storage returns Content-Disposition ${gotPdf.disposition} (PDF) and ${gotImg.disposition} (image, as client); bytes and content types unchanged`);

  // ---- 3. The override is part of the signature ----
  const tampered = savePdf.body.data!.downloadUrl.replace(
    /response-content-disposition=[^&]+/i,
    `response-content-disposition=${encodeURIComponent('attachment; filename="evil.exe"')}`,
  );
  assert(tampered !== savePdf.body.data!.downloadUrl, "tamper applied");
  const tamperedRes = await follow(tampered);
  const stripped = savePdf.body.data!.downloadUrl.replace(/&?response-content-disposition=[^&]+/i, "");
  const strippedRes = await follow(stripped);
  assert(tamperedRes.status === 403 && strippedRes.status === 403, `tamper ${tamperedRes.status} strip ${strippedRes.status}`);
  ok("changing or removing the signed response-content-disposition parameter -> 403 from storage (filename cannot be swapped client-side)");

  // ---- 4. Validation ----
  for (const query of ["?disposition=evil", "?disposition=ATTACHMENT", "?disposition=attachment&filename=x.exe", "?foo=1"]) {
    const bad = await download(member, T, pdf.id, query);
    assert(bad.status === 400 && bad.body.error?.code === "VALIDATION_ERROR", `${query} -> ${bad.status}`);
  }
  ok("unknown disposition value, wrong case, extra filename param, unknown param -> 400 VALIDATION_ERROR");

  // ---- 5. Multiple images: one batch, all fetchable ----
  const imageIds = [...imgs.map((i) => i.id), replyImg.id];
  const batch = await urls(member, T, imageIds);
  assert(batch.status === 200 && batch.body.data!.urls.length === 4, `batch ${batch.status}`);
  for (const entry of batch.body.data!.urls) {
    const got = await follow(entry.url);
    assert(got.status === 200 && got.bytes.equals(PNG), `batch image ${got.status}`);
    assert(!got.disposition || !/^attachment/i.test(got.disposition), "preview URLs stay inline");
  }
  ok("4 images (3 on the message + reply) resolved by one batch call; each preview URL serves the image inline");

  // ---- 6. Expired URL -> refresh ----
  const lifetimeMs = Date.parse(batch.body.data!.urls[0]!.expiresAt) - Date.now();
  if (lifetimeMs <= 90_000) {
    const oldUrl = batch.body.data!.urls[0]!.url;
    const oldSave = savePdf.body.data!.downloadUrl;
    await sleep(Math.max(0, Date.parse(savePdf.body.data!.expiresAt) - Date.now()) + 3_000);
    const expiredPreview = await follow(oldUrl);
    const expiredSave = await follow(oldSave);
    assert(expiredPreview.status === 403 && expiredSave.status === 403, `expired ${expiredPreview.status}/${expiredSave.status}`);
    const fresh = await urls(member, T, imageIds);
    const freshGot = await follow(fresh.body.data!.urls[0]!.url);
    assert(freshGot.status === 200, `refreshed preview ${freshGot.status}`);
    assert(Date.parse(fresh.body.data!.urls[0]!.expiresAt) > Date.now(), "refreshed expiry in the future");
    const freshSave = await download(member, T, pdf.id, "?disposition=attachment");
    const freshSaveGot = await follow(freshSave.body.data!.downloadUrl);
    assert(freshSaveGot.status === 200 && freshSaveGot.disposition === expected(pdf.originalFilename), "refreshed download");
    ok(`expiry (configured ${Math.round(lifetimeMs / 1000)}s): expired preview + download URLs -> 403; a new batch / download call returns working URLs`);
  } else {
    const again = await urls(member, T, imageIds);
    assert((await follow(again.body.data!.urls[0]!.url)).status === 200, "re-requested URL works");
    ok(`expiry wait skipped (configured ${Math.round(lifetimeMs / 1000)}s > 90s); a re-requested batch URL works`);
  }

  // ---- 7. Private topic ----
  const privImg = await upload(member, P, "private.png", "image/png", PNG);
  const privPost = await post(member, `${P}/messages`, "private file", [privImg.id]);
  assert(privPost.status === 201, `private post ${privPost.status}`);
  for (const query of ["", "?disposition=attachment"]) {
    const outsider = await download(client, P, privImg.id, query);
    assert(outsider.status === 404 && outsider.body.error?.code === "DISCUSSION_NOT_FOUND", `outsider ${query} ${outsider.status}`);
  }
  const outsiderUrls = await urls(client, P, [privImg.id]);
  assert(outsiderUrls.status === 404, `outsider urls ${outsiderUrls.status}`);
  const participant = await download(member, P, privImg.id, "?disposition=attachment");
  const moderator = await download(admin, P, privImg.id, "?disposition=attachment");
  assert(participant.status === 200 && moderator.status === 200, "participant + moderator download");
  assert((await follow(participant.body.data!.downloadUrl)).disposition === expected("private.png"), "private download name");
  ok("private topic: non-participant Client inline/attachment download + URL batch -> 404 DISCUSSION_NOT_FOUND; participant and admin download with original filename");

  // ---- 8. Archived / trashed ----
  const archId = await mkTopic(`Download Archived ${runId}`);
  const A = `${base}/${archId}`;
  const archImg = await upload(member, A, "archived.png", "image/png", PNG);
  assert((await post(member, `${A}/messages`, "x", [archImg.id])).status === 201, "archived fixture");
  await req(`${A}/archive`, { method: "POST", token: admin.accessToken, orgId });
  const archRead = await download(client, A, archImg.id, "?disposition=attachment");
  const archUrls = await urls(client, A, [archImg.id]);
  const archInit = await req(`${A}/attachments/uploads`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { filename: "x.png", contentType: "image/png", byteSize: PNG.length },
  });
  const archDel = await req(`${A}/attachments/${archImg.id}`, { method: "DELETE", token: member.accessToken, orgId });
  assert(archRead.status === 200 && archUrls.status === 200, `archived reads ${archRead.status}/${archUrls.status}`);
  assert(archInit.status === 409 && archInit.body.error?.code === "DISCUSSION_ARCHIVED", `archived init ${archInit.status}`);
  assert(archDel.status === 409 && archDel.body.error?.code === "DISCUSSION_ARCHIVED", `archived delete ${archDel.status}`);
  await req(`${A}/unarchive`, { method: "POST", token: admin.accessToken, orgId });
  await req(`${A}/trash`, { method: "POST", token: admin.accessToken, orgId });
  const trashMember = await download(member, A, archImg.id, "?disposition=attachment");
  const trashAdmin = await download(admin, A, archImg.id, "?disposition=attachment");
  const trashInit = await req(`${A}/attachments/uploads`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { filename: "x.png", contentType: "image/png", byteSize: PNG.length },
  });
  assert(trashMember.status === 404 && trashAdmin.status === 200, `trashed reads ${trashMember.status}/${trashAdmin.status}`);
  assert(trashInit.status === 409 && trashInit.body.error?.code === "DISCUSSION_TRASHED", `trashed init ${trashInit.status}`);
  ok("archived: Client preview + download 200, upload/delete 409 DISCUSSION_ARCHIVED; trashed: member download 404, admin 200, upload 409 DISCUSSION_TRASHED");

  // ---- 9. Client permissions unchanged ----
  const clientDelOther = await req(`${T}/attachments/${imgs[1]!.id}`, { method: "DELETE", token: client.accessToken, orgId });
  assert(clientDelOther.status === 403, `client delete other ${clientDelOther.status}`);
  ok("client: uploads + attachment-only reply 201 (fixture), downloads with filename 200, deleting a member's file 403");

  // ---- 10. Cross-org / cross-project ----
  const crossOrg = await req(`${T}/attachments/${pdf.id}/download?disposition=attachment`, { token: adminB.accessToken, orgId });
  assert(crossOrg.status === 403 && !JSON.stringify(crossOrg.body).includes("X-Amz"), `cross-org ${crossOrg.status}`);
  let crossProject = "skipped (one project)";
  if (project2Id) {
    const cp = await req(
      `/api/v1/orgs/${orgId}/projects/${project2Id}/discussions/${topicId}/attachments/${pdf.id}/download?disposition=attachment`,
      { token: admin.accessToken, orgId },
    );
    assert(cp.status === 404 && cp.body.error?.code === "DISCUSSION_NOT_FOUND", `cross-project ${cp.status}`);
    crossProject = "404 DISCUSSION_NOT_FOUND";
  }
  ok(`cross-org admin download?disposition=attachment -> 403 with no URL; cross-project -> ${crossProject}`);

  // ---- 11. Query counts: download is constant; list still batches ----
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
      store: { presignGet: async () => "https://minio.test/x" } as never,
      ids: systemIdGenerator,
      config: { r2PresignPutExpiresIn: "15m", r2PresignGetExpiresIn: "5m" },
    },
  );
  const actor = { orgId, projectId, userId: member.user.id, role: OrgRole.member };
  const countFor = async (fn: () => Promise<unknown>) => {
    sqls.length = 0;
    await fn();
    return { total: sqls.length, att: sqls.filter((s) => s.includes('"discussion_message_attachments"')).length };
  };
  const dlInline = await countFor(() => service.downloadAttachment(actor, topicId, pdf.id));
  const dlSave = await countFor(() => service.downloadAttachment(actor, topicId, pdf.id, { disposition: "attachment" }));
  const list = await countFor(() => service.listMessages(actor, topicId, { limit: 50 }));
  const replies = await countFor(() => service.listReplies(actor, topicId, root.body.data!.id, { limit: 50 }));
  const batchCount = await countFor(() => service.attachmentUrls(actor, topicId, imageIds));
  await logged.$disconnect();
  assert(dlSave.total === dlInline.total && dlSave.att === 1, `download queries ${dlInline.total}/${dlSave.total}`);
  assert(list.att === 1 && replies.att === 1 && batchCount.att === 1, `list ${list.att} replies ${replies.att} batch ${batchCount.att}`);
  ok(`no N+1: download inline ${dlInline.total} SQL = attachment ${dlSave.total} SQL (1 attachment lookup); listMessages ${list.total} SQL / ${list.att} attachment query; listReplies ${replies.att}; 4-image URL batch ${batchCount.att}`);

  // ---- 12. No new events / notifications; no key leakage ----
  const entries = await redis.xRange("pm.events", streamStart === "0-0" ? "-" : `(${streamStart}`, "+");
  const raw = entries.map((e) => JSON.stringify(e.message)).join("\n");
  assert(!/attachment|download|disposition/i.test(raw), "no attachment/download data or event types in pm.events");
  const types = [
    ...new Set(entries.map((e) => (JSON.parse(e.message.data ?? "{}") as { name?: string }).name ?? "?")),
  ].sort();
  const before = (await redis.xLen("pm.events")) as number;
  await download(member, T, pdf.id, "?disposition=attachment");
  await urls(member, T, imageIds);
  const after = (await redis.xLen("pm.events")) as number;
  assert(before === after, `reads published events ${before} -> ${after}`);
  const notifTypes = await prisma.notification.groupBy({ by: ["type"], where: { createdAt: { gte: t0 } } });
  assert(notifTypes.every((n) => !/attachment|download/i.test(String(n.type))), "no attachment notifications");
  assert(leaks.length === 0, `storage key leaked in: ${leaks.join(", ")}`);
  ok(`side effects: ${entries.length} pm.events entries since start, types [${types.join(", ")}] (pre-existing only, from posts); download/URL reads add 0 entries; notification types [${notifTypes.map((n) => n.type).join(", ")}]; ${requests} API responses scanned, 0 contained r2Key/key/orgs/`);

  await redis.quit();
  console.log("\n========== SUMMARY ==========");
  console.log(`All download runtime checks passed (${passed} groups).`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
