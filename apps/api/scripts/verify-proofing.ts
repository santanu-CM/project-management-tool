/**
 * Image/PDF proofing runtime verification - image/PDF proofing, versions/approval,
 * real API, Postgres, MinIO (R2 stand-in), Redis stream and realtime-service SSE.
 * Run: npx tsx --env-file=.env scripts/verify-proofing.ts
 * Every assertion is scoped to rows created by this run.
 */
import { Prisma, PrismaClient } from "@prisma/client";
import { createClient } from "redis";
import { systemClock } from "../src/lib/crypto.js";
import { createS3ObjectStore } from "../src/lib/object-store.js";
import { loadConfig } from "../src/config.js";
import { noopProofingEventPublisher } from "../src/modules/proofing/proofing.events.js";
import { createPrismaProofingRepository } from "../src/modules/proofing/proofing.repository.js";
import { ProofingService } from "../src/modules/proofing/proofing.service.js";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3010";
const EVENTS = process.env.EVENTS_BASE ?? "http://127.0.0.1:8083";
const PASS = seedPassword();
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const SECRET_BODY = "PROOF-SECRET-BODY";

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };
type User = { accessToken: string; user: { id: string } };
type Init = { attachmentId: string; uploadUrl: string; requiredHeaders: Record<string, string> };
type Annotation = { id: string; number: number; kind: string; resolvedAt: string | null; body: string };
type SseEvent = { name?: string; payload?: Record<string, unknown> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

const hits = new Map<string, number[]>();
async function pace(bucket: string) {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 61_000);
  if (recent.length >= 25) {
    const wait = 61_500 - (now - recent[0]!);
    console.log(`  (pacing ${bucket} for ${Math.ceil(wait / 1000)}s)`);
    await sleep(wait);
  }
  hits.set(bucket, [...recent.filter((t) => Date.now() - t < 61_000), Date.now()]);
}

const leaks: string[] = [];
function scanForKey(path: string, body: unknown) {
  const text = JSON.stringify(body, (k, v) => (k === "uploadUrl" || k === "downloadUrl" || k === "url" ? undefined : v));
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
  if (!path.endsWith("/uploads")) scanForKey(path, body);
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

/** Raw SSE subscriber via the same ticket flow the browser uses. */
async function subscribe(user: User, orgId: string) {
  const ticket = await req<{ ticket: string }>("/api/v1/realtime/ticket", { method: "POST", token: user.accessToken, orgId });
  assert(ticket.status === 200 && ticket.body.data, `ticket ${ticket.status}`);
  const events: { raw: string; event: SseEvent }[] = [];
  const ac = new AbortController();
  const res = await fetch(`${EVENTS}/events?ticket=${encodeURIComponent(ticket.body.data.ticket)}`, {
    signal: ac.signal,
    headers: { Accept: "text/event-stream" },
  });
  assert(res.status === 200, `sse status ${res.status}`);
  void (async () => {
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          const raw = line.slice(5).trim();
          try {
            events.push({ raw, event: JSON.parse(raw) as SseEvent });
          } catch {
            /* heartbeat */
          }
        }
      }
    } catch {
      /* aborted */
    }
  })();
  return { events, close: () => ac.abort() };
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
  const orgsB = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", { token: adminB.accessToken });
  const orgB = orgsB.body.data!.organizations[0]!.id;
  const projects = await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgId}/projects`, {
    token: admin.accessToken,
    orgId,
  });
  const projectId = projects.body.data!.projects[0]!.id;
  const P = `/api/v1/orgs/${orgId}/projects/${projectId}`;
  const runId = Date.now();

  const stages = await req<{ stages: { id: string }[] }>(`${P}/stages`, { token: admin.accessToken, orgId });
  const lists = await req<{ taskLists: { id: string }[] }>(`${P}/task-lists`, { token: admin.accessToken, orgId });
  const task = await req<{ id: string }>(`${P}/tasks`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `Proof ${runId}`, stageId: stages.body.data!.stages[0]!.id, taskListId: lists.body.data!.taskLists[0]!.id },
  });
  assert(task.status === 201, `create task ${task.status}`);
  const taskId = task.body.data!.id;
  const T = `${P}/tasks/${taskId}`;
  ok(`setup: task ${taskId} in project ${projectId}`);

  const lastEntry = await redis.xRevRange("pm.events", "+", "-", { COUNT: 1 });
  const streamStart = lastEntry[0]?.id ?? "0-0";
  const memberSse = await subscribe(member, orgId);
  const globexSse = await subscribe(adminB, orgB);
  await sleep(500);

  async function upload(user: User, filename: string, contentType: string, bytes: Buffer, purpose?: "files") {
    const init = await req<Init>(`${T}/attachments/uploads`, {
      method: "POST",
      token: user.accessToken,
      orgId,
      body: { filename, contentType, byteSize: bytes.length },
    });
    assert(init.status === 201, `init ${filename} ${init.status}`);
    const put = await fetch(init.body.data!.uploadUrl, { method: "PUT", headers: init.body.data!.requiredHeaders, body: bytes });
    assert(put.ok, `put ${filename} ${put.status}`);
    return req<{ id: string; commentId: string | null }>(`${T}/attachments`, {
      method: "POST",
      token: user.accessToken,
      orgId,
      body: {
        attachmentId: init.body.data!.attachmentId,
        filename,
        contentType,
        byteSize: bytes.length,
        ...(purpose ? { purpose } : {}),
      },
    });
  }

  // --- purpose: "files" ---------------------------------------------------
  const image = await upload(member, `mock-${runId}.png`, "image/png", PNG, "files");
  assert(image.status === 201, `files upload ${image.status}`);
  const imageId = image.body.data!.id;
  ok("member Files-section upload with purpose=files -> 201");

  const again = await req(`${T}/attachments`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { attachmentId: imageId, filename: `mock-${runId}.png`, contentType: "image/png", byteSize: PNG.length, purpose: "files" },
  });
  assert(again.status === 201, `idempotent complete ${again.status}`);
  ok("idempotent re-complete returns the existing row");

  const clientInit = await req<Init>(`${T}/attachments/uploads`, {
    method: "POST",
    token: client.accessToken,
    orgId,
    body: { filename: "client.png", contentType: "image/png", byteSize: PNG.length },
  });
  assert(clientInit.status === 201, `client init ${clientInit.status}`);
  const clientFiles = await req(`${T}/attachments`, {
    method: "POST",
    token: client.accessToken,
    orgId,
    body: { attachmentId: clientInit.body.data!.attachmentId, filename: "client.png", contentType: "image/png", byteSize: PNG.length, purpose: "files" },
  });
  assert(clientFiles.status === 403 && clientFiles.body.error?.code === "AUTH_FORBIDDEN", `client purpose ${clientFiles.status}`);
  ok("client purpose=files -> 403 AUTH_FORBIDDEN (no row)");

  const chip = await upload(member, `chip-${runId}.png`, "image/png", PNG);
  assert(chip.status === 201 && chip.body.data!.commentId === null, `comment-style upload ${chip.status}`);
  const comment = await req<{ id: string }>(`${T}/comments`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "chip", attachmentIds: [chip.body.data!.id] },
  });
  assert(comment.status === 201, `comment ${comment.status}`);
  ok("comment upload without purpose still works (unchanged path)");

  const pdf = await upload(admin, `spec-${runId}.pdf`, "application/pdf", PDF, "files");
  assert(pdf.status === 201, `pdf upload ${pdf.status}`);

  // --- GET proof -------------------------------------------------------------
  const proof = await req<{
    proofRootId: string;
    isLatest: boolean;
    attachment: Record<string, unknown>;
    viewUrl: { url: string; expiresAt: string };
    permissions: Record<string, boolean>;
    versions: unknown[];
  }>(`${T}/attachments/${imageId}/proof`, { token: client.accessToken, orgId });
  assert(proof.status === 200, `proof ${proof.status}`);
  assert(!("r2Key" in proof.body.data!.attachment), "proof has r2Key");
  assert(proof.body.data!.versions.length === 1, "versions");
  assert(proof.body.data!.proofRootId === imageId && proof.body.data!.isLatest === true, "proof root/latest");
  assert(
    JSON.stringify(proof.body.data!.permissions) ===
      JSON.stringify({
        canAnnotate: true,
        canModerate: false,
        canResolveAny: false,
        canApprove: true,
        canUploadVersion: false,
      }),
    `client permissions ${JSON.stringify(proof.body.data!.permissions)}`,
  );
  const view = await fetch(proof.body.data!.viewUrl.url);
  const viewBytes = Buffer.from(await view.arrayBuffer());
  assert(view.status === 200 && viewBytes.equals(PNG), `view url ${view.status}`);
  ok("client GET proof: metadata without r2Key, presigned view URL serves the exact bytes, client permissions");

  const chipProof = await req(`${T}/attachments/${chip.body.data!.id}/proof`, { token: admin.accessToken, orgId });
  assert(chipProof.status === 400 && chipProof.body.error?.code === "PROOF_NOT_SUPPORTED", `comment proof ${chipProof.status}`);
  ok("comment attachment -> 400 PROOF_NOT_SUPPORTED");

  const pdfId = pdf.body.data!.id;
  const pdfProof = await req<{
    attachment: { contentType: string };
    viewUrl: { url: string };
  }>(`${T}/attachments/${pdfId}/proof`, { token: member.accessToken, orgId });
  assert(pdfProof.status === 200 && pdfProof.body.data!.attachment.contentType === "application/pdf", `pdf proof ${pdfProof.status}`);
  const pdfView = await fetch(pdfProof.body.data!.viewUrl.url);
  assert(pdfView.status === 200, `pdf view ${pdfView.status}`);
  ok("Task Files PDF GET proof + presigned view URL (200)");

  const PA = `${T}/attachments/${pdfId}/annotations`;
  const pdfPin1 = await req<Annotation>(PA, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { kind: "pin", page: 1, x: 0.2, y: 0.2, body: `${SECRET_BODY} pdf p1` },
  });
  assert(pdfPin1.status === 201 && pdfPin1.body.data!.page === 1, `pdf p1 ${pdfPin1.status}`);
  const pdfPin2 = await req<Annotation>(PA, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { kind: "pin", page: 2, x: 0.5, y: 0.5, body: `${SECRET_BODY} pdf p2` },
  });
  assert(pdfPin2.status === 201 && pdfPin2.body.data!.page === 2, `pdf p2 ${pdfPin2.status}`);
  ok("PDF annotations on page 1 and page 2");

  // --- Annotation CRUD ---------------------------------------------------------
  const A = `${T}/attachments/${imageId}/annotations`;
  const create = (user: User, body: Record<string, unknown>) =>
    req<Annotation>(A, { method: "POST", token: user.accessToken, orgId, body });

  const pin = await create(client, { kind: "pin", x: 0.25, y: 0.5, body: `${SECRET_BODY} client pin` });
  assert(pin.status === 201 && pin.body.data!.number === 1 && pin.body.data!.kind === "pin", `pin ${pin.status}`);
  const rect = await create(member, { kind: "rect", x: 0.1, y: 0.2, width: 0.3, height: 0.4, body: `${SECRET_BODY} member box` });
  assert(rect.status === 201 && rect.body.data!.number === 2, `rect ${rect.status}`);
  ok("client pin #1 and member rect #2 created");

  for (const [label, body, code] of [
    ["rect off the right edge", { kind: "rect", x: 0.9, y: 0.1, width: 0.5, height: 0.1, body: "x" }, "PROOF_ANNOTATION_INVALID"],
    ["page 2 on an image", { kind: "pin", x: 0.5, y: 0.5, page: 2, body: "x" }, "PROOF_ANNOTATION_INVALID"],
    ["pin with a size", { kind: "pin", x: 0.5, y: 0.5, width: 0.2, body: "x" }, "PROOF_ANNOTATION_INVALID"],
    ["unknown field", { kind: "pin", x: 0.5, y: 0.5, body: "x", authorId: admin.user.id }, "VALIDATION_ERROR"],
    ["empty body", { kind: "pin", x: 0.5, y: 0.5, body: "   " }, "VALIDATION_ERROR"],
  ] as const) {
    const res = await create(member, body as Record<string, unknown>);
    assert(res.status === 400 && res.body.error?.code === code, `${label}: ${res.status} ${res.body.error?.code}`);
  }
  ok("invalid geometry -> PROOF_ANNOTATION_INVALID; strict body/empty text -> VALIDATION_ERROR");

  const del2 = await req(`${A}/${rect.body.data!.id}`, { method: "DELETE", token: member.accessToken, orgId });
  assert(del2.status === 200, `delete #2 ${del2.status}`);
  const third = await create(member, { kind: "pin", x: 0.7, y: 0.7, body: "after delete" });
  assert(third.status === 201 && third.body.data!.number === 3, `#3 got ${third.body.data?.number}`);
  ok("deleting the highest number (#2) does not reissue it: next is #3");

  const burst = await Promise.all(
    Array.from({ length: 6 }, (_, i) => create(member, { kind: "pin", x: 0.05 * (i + 1), y: 0.9, body: `burst ${i}` })),
  );
  const burstNumbers = burst.map((r) => r.body.data!.number).sort((a, b) => a - b);
  assert(JSON.stringify(burstNumbers) === JSON.stringify([4, 5, 6, 7, 8, 9]), `burst ${burstNumbers}`);
  ok(`6 concurrent creates got unique consecutive numbers ${burstNumbers.join(",")}`);

  // --- Permissions -----------------------------------------------------------------
  const pinId = pin.body.data!.id;
  const thirdId = third.body.data!.id;
  const checks: [string, User, string, string, Record<string, unknown> | undefined, number][] = [
    ["member edits client's text", member, "PATCH", pinId, { body: "hijack" }, 403],
    ["admin edits client's text", admin, "PATCH", pinId, { body: "hijack" }, 403],
    ["client resolves member's", client, "PATCH", thirdId, { resolved: true }, 403],
    ["client deletes member's", client, "DELETE", thirdId, undefined, 403],
    ["member deletes client's", member, "DELETE", pinId, undefined, 403],
    ["client edits own text", client, "PATCH", pinId, { body: `${SECRET_BODY} edited` }, 200],
    ["member resolves client's", member, "PATCH", pinId, { resolved: true }, 200],
    ["client reopens own", client, "PATCH", pinId, { resolved: false }, 200],
    ["client resolves own", client, "PATCH", pinId, { resolved: true }, 200],
  ];
  for (const [label, user, method, id, body, status] of checks) {
    const res = await req<Annotation>(`${A}/${id}`, { method, token: user.accessToken, orgId, body });
    assert(res.status === status, `${label}: ${res.status} ${res.body.error?.code}`);
  }
  const noop = await req<Annotation>(`${A}/${pinId}`, { method: "PATCH", token: client.accessToken, orgId, body: { resolved: true } });
  assert(noop.status === 200, "noop");
  const adminDel = await req(`${A}/${thirdId}`, { method: "DELETE", token: admin.accessToken, orgId });
  assert(adminDel.status === 200, `admin delete ${adminDel.status}`);
  ok(`permission matrix (${checks.length} cases) + admin moderation delete`);

  const list = await req<{ annotations: Annotation[]; nextCursor: number | null }>(`${A}?limit=3`, { token: client.accessToken, orgId });
  assert(list.status === 200 && list.body.data!.annotations.length === 3 && list.body.data!.nextCursor !== null, "page 1");
  const page2 = await req<{ annotations: Annotation[]; nextCursor: number | null }>(
    `${A}?limit=500&cursor=${list.body.data!.nextCursor}`,
    { token: client.accessToken, orgId },
  );
  const allNumbers = [...list.body.data!.annotations, ...page2.body.data!.annotations].map((a) => a.number);
  assert(JSON.stringify(allNumbers) === JSON.stringify([1, 4, 5, 6, 7, 8, 9]), `list numbers ${allNumbers}`);
  ok(`cursor pagination returns ${allNumbers.join(",")} in order`);

  // --- Versions + approval -----------------------------------------------------------
  async function uploadVersion(fromId: string, filename: string) {
    const init = await req<Init>(`${T}/attachments/${fromId}/versions/uploads`, {
      method: "POST",
      token: member.accessToken,
      orgId,
      body: { filename, contentType: "image/png", byteSize: PNG.length },
    });
    assert(init.status === 200, `version init ${filename} ${init.status}`);
    const put = await fetch(init.body.data!.uploadUrl, {
      method: "PUT",
      headers: init.body.data!.requiredHeaders,
      body: PNG,
    });
    assert(put.ok, `version put ${filename} ${put.status}`);
    return req<{ id: string; version: number; approvalStatus: string }>(`${T}/attachments/${fromId}/versions`, {
      method: "POST",
      token: member.accessToken,
      orgId,
      body: {
        attachmentId: init.body.data!.attachmentId,
        filename,
        contentType: "image/png",
        byteSize: PNG.length,
      },
    });
  }

  const v1Ann = await req<{ annotations: Annotation[] }>(`${A}`, { token: member.accessToken, orgId });
  assert(v1Ann.status === 200 && v1Ann.body.data!.annotations.length > 0, "v1 annotations present");

  const v2Res = await uploadVersion(imageId, `mock-v2-${runId}.png`);
  assert(v2Res.status === 201 && v2Res.body.data!.version === 2, `v2 ${v2Res.status}`);
  const imageV2Id = v2Res.body.data!.id;

  const filesList = await req<{ attachments: { id: string; version: number }[] }>(`${T}/attachments`, {
    token: member.accessToken,
    orgId,
  });
  assert(
    filesList.body.data!.attachments.some((a) => a.id === imageV2Id && a.version === 2),
    "files list shows latest version row only",
  );
  assert(!filesList.body.data!.attachments.some((a) => a.id === imageId), "v1 hidden from files list");

  const proofV1 = await req<{ isLatest: boolean; permissions: { canAnnotate: boolean } }>(
    `${T}/attachments/${imageId}/proof`,
    { token: member.accessToken, orgId },
  );
  assert(proofV1.status === 200 && proofV1.body.data!.isLatest === false && proofV1.body.data!.permissions.canAnnotate === false, "v1 read-only");
  const v1Still = await req<{ annotations: Annotation[] }>(`${A}`, { token: member.accessToken, orgId });
  assert(v1Still.body.data!.annotations.length === v1Ann.body.data!.annotations.length, "v1 annotations preserved");

  const oldWrite = await create(member, { kind: "pin", x: 0.1, y: 0.1, body: "on v1" });
  assert(oldWrite.status === 409 && oldWrite.body.error?.code === "PROOF_VERSION_NOT_LATEST", `v1 write ${oldWrite.status}`);

  const memberApprove = await req(`${T}/attachments/${imageV2Id}/approval`, {
    method: "PUT",
    token: member.accessToken,
    orgId,
    body: { status: "approved" },
  });
  assert(memberApprove.status === 403, `member approve ${memberApprove.status}`);

  const approve = await req<{ approvalStatus: string }>(`${T}/attachments/${imageV2Id}/approval`, {
    method: "PUT",
    token: client.accessToken,
    orgId,
    body: { status: "approved" },
  });
  assert(approve.status === 200 && approve.body.data!.approvalStatus === "approved", `approve v2 ${approve.status}`);

  const A2 = `${T}/attachments/${imageV2Id}/annotations`;
  const decidedWrite = await req<Annotation>(A2, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { kind: "pin", x: 0.2, y: 0.2, body: "on decided v2" },
  });
  assert(
    decidedWrite.status === 409 && decidedWrite.body.error?.code === "PROOF_VERSION_DECIDED",
    `decided write ${decidedWrite.status} ${decidedWrite.body.error?.code}`,
  );

  const v3Res = await uploadVersion(imageV2Id, `mock-v3-${runId}.png`);
  assert(v3Res.status === 201 && v3Res.body.data!.version === 3, `v3 after decided ${v3Res.status}`);
  const imageLatestId = v3Res.body.data!.id;
  ok("Versions: v2 upload, files list latest-only, v1 annotations kept, approval matrix, v3 after decided");

  // --- Isolation ------------------------------------------------------------------------
  const globexPath = `/api/v1/orgs/${orgB}/projects/${projectId}/tasks/${taskId}/attachments/${imageId}`;
  const g1 = await req(`${globexPath}/proof`, { token: adminB.accessToken, orgId: orgB });
  const g2 = await req(`${globexPath}/annotations`, { token: adminB.accessToken, orgId: orgB });
  const g3 = await req(`${globexPath}/annotations/${pinId}`, { method: "DELETE", token: adminB.accessToken, orgId: orgB });
  assert([g1, g2, g3].every((r) => r.status === 404), `globex ${g1.status}/${g2.status}/${g3.status}`);
  const g4 = await req(`${T}/attachments/${imageId}/proof`, { token: adminB.accessToken, orgId });
  assert(g4.status === 403, `globex on acme path ${g4.status}`);
  ok("Globex admin: 404 on Acme ids via Globex path, 403 on Acme path");

  // --- Database guarantees --------------------------------------------------------------
  const otherTask = await prisma.task.findFirst({ where: { orgId, projectId, id: { not: taskId } }, select: { id: true } });
  const rejects = async (label: string, sql: Prisma.Sql) => {
    try {
      await prisma.$executeRaw(sql);
    } catch {
      return;
    }
    throw new Error(`DB accepted ${label}`);
  };
  await rejects(
    "task drift",
    Prisma.sql`INSERT INTO proof_annotations (id, org_id, project_id, task_id, attachment_id, author_id, number, kind, page, x, y, width, height, body, updated_at)
      VALUES (gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, ${otherTask!.id}::uuid, ${imageId}::uuid, ${member.user.id}::uuid, 900, 'pin', 1, 0.5, 0.5, 0, 0, 'x', now())`,
  );
  await rejects(
    "rect without area",
    Prisma.sql`INSERT INTO proof_annotations (id, org_id, project_id, task_id, attachment_id, author_id, number, kind, page, x, y, width, height, body, updated_at)
      VALUES (gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, ${taskId}::uuid, ${imageId}::uuid, ${member.user.id}::uuid, 901, 'rect', 1, 0.5, 0.5, 0, 0.1, 'x', now())`,
  );
  await rejects(
    "duplicate number",
    Prisma.sql`INSERT INTO proof_annotations (id, org_id, project_id, task_id, attachment_id, author_id, number, kind, page, x, y, width, height, body, updated_at)
      VALUES (gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, ${taskId}::uuid, ${imageId}::uuid, ${member.user.id}::uuid, 1, 'pin', 1, 0.5, 0.5, 0, 0, 'x', now())`,
  );
  ok("DB rejects task drift (composite FK), zero-area rect (CHECK) and duplicate numbers (unique)");

  const audits = await prisma.auditLog.findMany({
    where: { orgId, taskId, resourceType: "proof_annotation" },
    orderBy: { createdAt: "asc" },
  });
  const actions = audits.map((a) => a.action);
  for (const action of ["proof_annotation.created", "proof_annotation.updated", "proof_annotation.resolved", "proof_annotation.deleted"]) {
    assert(actions.includes(action), `audit ${action} missing`);
  }
  assert(!JSON.stringify(audits).includes(SECRET_BODY), "audit leaks body");
  assert(audits.every((a) => a.resourceId !== null), "audit resourceId");
  ok(`${audits.length} audit rows (created/updated/resolved/deleted), none contain annotation text`);

  // --- Redis stream + SSE -------------------------------------------------------------------
  await sleep(1500);
  const entries = await redis.xRange("pm.events", `(${streamStart}`, "+");
  const ours = entries
    .map((e) => JSON.parse(e.message.data!) as { name: string; payload: Record<string, unknown> })
    .filter((e) => e.name.startsWith("proof_") && e.payload.taskId === taskId);
  const uploaded = ours.filter((e) => e.name === "proof_file_uploaded");
  const changed = ours.filter((e) => e.name === "proof_annotation_changed");
  assert(uploaded.length === 4, `proof_file_uploaded count ${uploaded.length} (v1 image, pdf, v2, v3)`);
  assert(
    JSON.stringify(Object.keys(uploaded[0]!.payload).sort()) ===
      JSON.stringify(["attachmentId", "contentType", "orgId", "projectId", "proofRootId", "taskId", "uploadedByUserId", "version"]),
    `upload payload keys ${Object.keys(uploaded[0]!.payload)}`,
  );
  const changes = changed.map((e) => e.payload.change).join(",");
  // creates: #1 #2 #3 + 6 burst = 9; deletes: #2, #3; client edit; resolve, reopen, resolve
  assert(changed.length === 17, `proof_annotation_changed count ${changed.length}: ${changes}`);
  assert(
    JSON.stringify(Object.keys(changed[0]!.payload).sort()) ===
      JSON.stringify(["actorUserId", "annotationId", "attachmentId", "change", "orgId", "projectId", "taskId"]),
    `change payload keys ${Object.keys(changed[0]!.payload)}`,
  );
  const streamText = JSON.stringify(ours);
  assert(!streamText.includes(SECRET_BODY) && !streamText.includes("mock-") && !streamText.includes("orgs/"), "stream leaks");
  ok(`stream: 4 proof_file_uploaded + 17 proof_annotation_changed (${changes}); IDs only, no text/filename/key`);

  const memberProof = memberSse.events.filter((e) => e.event.name?.startsWith("proof_") && e.event.payload?.taskId === taskId);
  assert(memberProof.length === ours.length, `member SSE got ${memberProof.length}/${ours.length}`);
  const rawText = memberProof.map((e) => e.raw).join("\n");
  assert(!rawText.includes(SECRET_BODY) && !rawText.includes("mock-") && !rawText.includes("orgs/"), "SSE leaks");
  const globexProof = globexSse.events.filter((e) => e.event.name?.startsWith("proof_"));
  assert(globexProof.length === 0, `Globex SSE got ${globexProof.length}`);
  ok(`SSE: Acme member received all ${memberProof.length} proof events (raw payloads IDs-only); Globex received 0`);
  memberSse.close();
  globexSse.close();

  // --- Query shape (no N+1) -----------------------------------------------------------------
  const counting = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  let queries = 0;
  counting.$on("query", () => {
    queries += 1;
  });
  const config = loadConfig();
  const service = new ProofingService(
    createPrismaProofingRepository(counting),
    createS3ObjectStore(config),
    systemClock,
    noopProofingEventPublisher,
    config,
  );
  const memberActor = { orgId, projectId, userId: member.user.id, role: "member" as const };
  queries = 0;
  const small = await service.listAnnotations(memberActor, taskId, imageId, { limit: 2 });
  const smallQueries = queries;
  queries = 0;
  const large = await service.listAnnotations(memberActor, taskId, imageId, { limit: 500 });
  const largeQueries = queries;
  assert(small.annotations.length === 2 && large.annotations.length === 7, "list sizes");
  assert(smallQueries === largeQueries, `N+1: ${smallQueries} vs ${largeQueries}`);
  queries = 0;
  await service.getProof(memberActor, taskId, imageId);
  const proofQueries = queries;
  ok(`list annotations: ${largeQueries} queries for 7 rows = ${smallQueries} for 2 rows; GET proof: ${proofQueries} queries`);
  await counting.$disconnect();

  // --- Cascade on file delete -----------------------------------------------------------------
  const delFile = await req(`${T}/attachments/${imageLatestId}`, { method: "DELETE", token: member.accessToken, orgId });
  assert(delFile.status === 200, `delete file ${delFile.status}`);
  const familyIds = [imageId, imageV2Id, imageLatestId];
  const remaining = await prisma.proofAnnotation.count({ where: { attachmentId: { in: familyIds } } });
  assert(remaining === 0, `cascade left ${remaining}`);
  const familyRows = await prisma.taskAttachment.count({ where: { id: { in: familyIds } } });
  assert(familyRows === 0, `family rows left ${familyRows}`);
  ok("deleting latest removes whole version family and cascades annotations");

  assert(leaks.length === 0, `storage key leaked in: ${leaks.join(", ")}`);
  ok("no API response carried r2Key / key / orgs/ paths");

  console.log(`\nProofing runtime verification: ${passed} checks passed`);
  await redis.quit();
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("FAIL:", error instanceof Error ? error.message : error);
  process.exit(1);
});
