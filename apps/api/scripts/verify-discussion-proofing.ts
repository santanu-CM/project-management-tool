/**
 * Discussion proofing runtime verification - proof on linked message attachments.
 * Run: npx tsx --env-file=.env scripts/verify-discussion-proofing.ts
 *
 * Requires API on API_BASE (default http://127.0.0.1:3010), Postgres, MinIO, Redis.
 * Optional: realtime-service on EVENTS_BASE (default http://127.0.0.1:8083) for SSE checks.
 */
import { PrismaClient } from "@prisma/client";
import { createClient } from "redis";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3010";
const EVENTS = process.env.EVENTS_BASE ?? "http://127.0.0.1:8083";
const PASS = seedPassword();
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const SECRET_BODY = "G-SECRET-ANNOTATION";

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };
type User = { accessToken: string; user: { id: string } };
type Init = { attachmentId: string; uploadUrl: string; requiredHeaders: Record<string, string> };
type Att = { id: string; version?: number; approvalStatus?: string };
type Msg = { id: string; body: string; attachments: Att[] };
type Annotation = { id: string; number: number };
type Proof = {
  isLatest: boolean;
  permissions: { canAnnotate: boolean };
  versions: { id: string; version: number }[];
};
type SseEvent = { name?: string; payload?: Record<string, unknown> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

const hits = new Map<string, number[]>();
async function pace(bucket: string) {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 61_000);
  if (recent.length >= 22) {
    await sleep(61_500 - (now - recent[0]!));
  }
  hits.set(bucket, [...(hits.get(bucket) ?? []).filter((t) => Date.now() - t < 61_000), Date.now()]);
}

let passed = 0;
function ok(msg: string) {
  passed += 1;
  console.log(`PASS: ${msg}`);
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function req<T>(
  path: string,
  opts: { method?: string; token?: string; orgId?: string; body?: unknown; skipPace?: boolean; skipRetry?: boolean } = {},
): Promise<{ status: number; body: Envelope<T> }> {
  const method = opts.method ?? "GET";
  if (method !== "GET" && !opts.skipPace) await pace(`${method} ${path.split("?")[0]!.replace(UUID, ":id")}`);
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.orgId) headers["X-Org-Id"] = opts.orgId;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  let res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (!opts.skipRetry) {
    for (let attempt = 0; res.status === 429 && attempt < 3; attempt += 1) {
      await sleep((Number(res.headers.get("retry-after") ?? "30") + 1) * 1000);
      res = await fetch(`${API}${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
    }
  }
  return { status: res.status, body: (await res.json()) as Envelope<T> };
}

async function login(email: string): Promise<User> {
  const res = await req<User>("/api/v1/auth/login", { method: "POST", body: { email, password: PASS } });
  assert(res.status === 200 && res.body.data, `login ${email}`);
  return res.body.data;
}

async function subscribe(user: User, orgId: string) {
  const ticket = await req<{ ticket: string }>("/api/v1/realtime/ticket", {
    method: "POST",
    token: user.accessToken,
    orgId,
  });
  assert(ticket.status === 200 && ticket.body.data, "sse ticket");
  const events: { raw: string; event: SseEvent }[] = [];
  const ac = new AbortController();
  const res = await fetch(`${EVENTS}/events?ticket=${encodeURIComponent(ticket.body.data!.ticket)}`, {
    signal: ac.signal,
    headers: { Accept: "text/event-stream" },
  });
  assert(res.status === 200, `sse connect ${res.status}`);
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
  console.log("Discussion proofing verifier\n");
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
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
  const runId = Date.now();

  const lastEntry = await redis.xRevRange("pm.events", "+", "-", { COUNT: 1 });
  const streamStart = lastEntry[0]?.id ?? "0-0";

  const memberSse = await subscribe(member, orgId);
  const clientSse = await subscribe(client, orgId);
  await sleep(500);

  const topic = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `G Verify ${runId}` },
  });
  assert(topic.status === 201, `topic ${topic.status}`);
  const topicId = topic.body.data!.id;
  const T = `${base}/${topicId}`;

  const priv = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `G Private ${runId}`, visibility: "private", participantUserIds: [member.user.id] },
  });
  assert(priv.status === 201, `private topic ${priv.status}`);
  const P = `${base}/${priv.body.data!.id}`;

  async function upload(user: User, topicBase: string, filename: string, bytes: Buffer) {
    const init = await req<Init>(`${topicBase}/attachments/uploads`, {
      method: "POST",
      token: user.accessToken,
      orgId,
      body: { filename, contentType: "image/png", byteSize: bytes.length },
    });
    assert(init.status === 201, `init ${filename} ${init.status}`);
    const put = await fetch(init.body.data!.uploadUrl, {
      method: "PUT",
      headers: init.body.data!.requiredHeaders,
      body: bytes,
    });
    assert(put.ok, `put ${filename}`);
    const done = await req<Att>(`${topicBase}/attachments`, {
      method: "POST",
      token: user.accessToken,
      orgId,
      body: {
        attachmentId: init.body.data!.attachmentId,
        filename,
        contentType: "image/png",
        byteSize: bytes.length,
      },
    });
    assert(done.status === 201, `complete ${filename}`);
    return done.body.data!;
  }

  const draft = await upload(member, T, `g-draft-${runId}.png`, PNG);
  const draftProof = await req(`${T}/attachments/${draft.id}/proof`, { token: member.accessToken, orgId });
  assert(draftProof.body.error?.code === "DISCUSSION_PROOF_NOT_SUPPORTED", "draft gate");
  ok("draft attachment -> DISCUSSION_PROOF_NOT_SUPPORTED");

  const linked = await upload(member, T, `g-v1-${runId}.png`, PNG);
  const posted = await req<Msg>(`${T}/messages`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "G proof file", attachmentIds: [linked.id] },
  });
  assert(posted.status === 201, `post message ${posted.status}`);
  const v1Id = linked.id;
  const attBase = `${T}/attachments/${v1Id}`;
  const A = `${attBase}/annotations`;

  const proof = await req<Proof>(`${attBase}/proof`, { token: member.accessToken, orgId });
  assert(proof.status === 200 && proof.body.data!.isLatest, "proof v1");
  const proofText = JSON.stringify(proof.body);
  assert(!/"r2Key"\s*:/.test(proofText), "proof leak r2Key");
  ok("GET proof on linked image (no r2Key)");

  const pin = await req<Annotation>(A, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { kind: "pin", x: 0.5, y: 0.5, body: SECRET_BODY },
  });
  assert(pin.status === 201, `pin ${pin.status}`);
  ok("POST annotation on latest pending");

  const privFile = await upload(member, P, `g-priv-${runId}.png`, PNG);
  const privPost = await req<Msg>(`${P}/messages`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "private proof", attachmentIds: [privFile.id] },
  });
  assert(privPost.status === 201, "private post");
  const privProofClient = await req(`${P}/attachments/${privFile.id}/proof`, { token: client.accessToken, orgId });
  assert(privProofClient.status === 404 && privProofClient.body.error?.code === "DISCUSSION_NOT_FOUND", "private 404");
  const privProofMember = await req(`${P}/attachments/${privFile.id}/proof`, { token: member.accessToken, orgId });
  assert(privProofMember.status === 200, "private participant read");
  ok("private topic: non-participant proof -> 404 DISCUSSION_NOT_FOUND; participant 200");

  const archTopic = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `G Arch ${runId}` },
  });
  const archId = archTopic.body.data!.id;
  const AT = `${base}/${archId}`;
  const archFile = await upload(member, AT, `g-arch-${runId}.png`, PNG);
  await req(`${AT}/messages`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "arch", attachmentIds: [archFile.id] },
  });
  await req(`${AT}/archive`, { method: "POST", token: admin.accessToken, orgId });
  const archRead = await req(`${AT}/attachments/${archFile.id}/proof`, { token: member.accessToken, orgId });
  assert(archRead.status === 200, "archived read proof");
  const archWrite = await req(`${AT}/attachments/${archFile.id}/annotations`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { kind: "pin", x: 0.1, y: 0.1, body: "nope" },
  });
  assert(archWrite.status === 409 && archWrite.body.error?.code === "DISCUSSION_ARCHIVED", "archived annotate");
  ok("archived topic: proof read 200, annotate 409 DISCUSSION_ARCHIVED");

  const trashTopic = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `G Trash ${runId}` },
  });
  const trashId = trashTopic.body.data!.id;
  const TT = `${base}/${trashId}`;
  const trashFile = await upload(member, TT, `g-trash-${runId}.png`, PNG);
  await req(`${TT}/messages`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "trash proof", attachmentIds: [trashFile.id] },
  });
  await req(`${TT}/trash`, { method: "POST", token: admin.accessToken, orgId });
  const trashMemberProof = await req(`${TT}/attachments/${trashFile.id}/proof`, {
    token: member.accessToken,
    orgId,
  });
  assert(trashMemberProof.status === 404, `trashed member proof read ${trashMemberProof.status}`);
  const trashAdminProof = await req(`${TT}/attachments/${trashFile.id}/proof`, {
    token: admin.accessToken,
    orgId,
  });
  assert(trashAdminProof.status === 200, "trashed admin proof read");
  const trashWrite = await req(`${TT}/attachments/${trashFile.id}/annotations`, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { kind: "pin", x: 0.15, y: 0.15, body: "trash write" },
  });
  assert(trashWrite.status === 409 && trashWrite.body.error?.code === "DISCUSSION_TRASHED", "trashed annotate");
  ok("trashed topic: member proof 404, admin read 200, annotate 409 DISCUSSION_TRASHED");

  async function uploadVersion(fromId: string, filename: string) {
    const init = await req<Init>(`${T}/attachments/${fromId}/versions/uploads`, {
      method: "POST",
      token: member.accessToken,
      orgId,
      body: { filename, contentType: "image/png", byteSize: PNG.length },
    });
    assert(init.status === 200, `version init ${init.status}`);
    const put = await fetch(init.body.data!.uploadUrl, {
      method: "PUT",
      headers: init.body.data!.requiredHeaders,
      body: PNG,
    });
    assert(put.ok, "version put");
    return req<Att>(`${T}/attachments/${fromId}/versions`, {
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

  const v2Res = await uploadVersion(v1Id, `g-v2-${runId}.png`);
  assert(v2Res.status === 201 && v2Res.body.data!.version === 2, `v2 ${v2Res.status}`);
  const v2Id = v2Res.body.data!.id;

  const sync = await req<{ messages: Msg[] }>(`${T}/messages?limit=20`, { token: member.accessToken, orgId });
  const msg = sync.body.data!.messages.find((m) => m.id === posted.body.data!.id);
  assert(msg && msg.attachments.length === 1 && msg.attachments[0]!.id === v2Id, "message list latest chip only");
  ok("message attachments show latest version id only (no second chip)");

  const v1Proof = await req<Proof>(`${T}/attachments/${v1Id}/proof`, { token: member.accessToken, orgId });
  assert(v1Proof.body.data!.isLatest === false && v1Proof.body.data!.permissions.canAnnotate === false, "v1 ro");
  const oldPin = await req(A, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { kind: "pin", x: 0.2, y: 0.2, body: "on v1" },
  });
  assert(oldPin.status === 409 && oldPin.body.error?.code === "PROOF_VERSION_NOT_LATEST", "v1 write blocked");

  const v1Anns = await req<{ annotations: Annotation[] }>(A, { token: member.accessToken, orgId });
  assert(v1Anns.body.data!.annotations.length >= 1, "v1 marks kept");
  ok("Version parity: v2 upload, latest chip, v1 read-only with annotations preserved");

  const memberApprove = await req(`${T}/attachments/${v2Id}/approval`, {
    method: "PUT",
    token: member.accessToken,
    orgId,
    body: { status: "approved" },
  });
  assert(memberApprove.status === 403, "member cannot approve");
  const approve = await req(`${T}/attachments/${v2Id}/approval`, {
    method: "PUT",
    token: client.accessToken,
    orgId,
    body: { status: "approved" },
  });
  assert(approve.status === 200, "client approve v2");
  const decidedWrite = await req(`${T}/attachments/${v2Id}/annotations`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { kind: "pin", x: 0.3, y: 0.3, body: "on decided" },
  });
  assert(decidedWrite.status === 409 && decidedWrite.body.error?.code === "PROOF_VERSION_DECIDED", "decided block");
  const v3Res = await uploadVersion(v2Id, `g-v3-${runId}.png`);
  assert(v3Res.status === 201 && v3Res.body.data!.version === 3, "v3 after decided");
  const v3Id = v3Res.body.data!.id;
  const reject = await req(`${T}/attachments/${v3Id}/approval`, {
    method: "PUT",
    token: client.accessToken,
    orgId,
    body: { status: "rejected" },
  });
  assert(reject.status === 200, "client reject v3");
  const rejectWrite = await req(`${T}/attachments/${v3Id}/annotations`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { kind: "pin", x: 0.4, y: 0.4, body: "after reject" },
  });
  assert(rejectWrite.status === 409 && rejectWrite.body.error?.code === "PROOF_VERSION_DECIDED", "reject ro");
  ok("approval matrix + v3 after decided + client reject locks version");

  const globexProof = await req(`${T}/attachments/${v1Id}/proof`, { token: adminB.accessToken, orgId: orgB });
  assert(globexProof.status === 403, "cross-org wrong org header");
  ok("cross-tenant: Globex token on Acme path -> 403");

  const del = await req(`${T}/attachments/${v3Id}`, {
    method: "DELETE",
    token: member.accessToken,
    orgId,
  });
  assert(del.status === 200, `family delete ${del.status}`);
  const annCount = await prisma.discussionProofAnnotation.count({
    where: { orgId, attachmentId: { in: [v1Id, v2Id, v3Id] } },
  });
  assert(annCount === 0, "annotations cascade");
  ok("family delete removes proof rows");

  const taskComment = await prisma.taskAttachment.findFirst({
    where: { orgId, commentId: { not: null } },
  });
  if (taskComment) {
    const taskProof = await req(
      `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskComment.taskId}/attachments/${taskComment.id}/proof`,
      { token: member.accessToken, orgId },
    );
    assert(taskProof.body.error?.code === "PROOF_NOT_SUPPORTED", "task comment gate");
    ok("task comment attachment still PROOF_NOT_SUPPORTED");
  } else {
    ok("task comment gate skipped (no seed row)");
  }

  const rlTopic = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `G Rate ${runId}` },
  });
  const RL = `${base}/${rlTopic.body.data!.id}`;
  const rlFile = await upload(member, RL, `g-rate-${runId}.png`, PNG);
  await req(`${RL}/messages`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "rate", attachmentIds: [rlFile.id] },
  });
  const rlBase = `${RL}/attachments/${rlFile.id}/annotations`;
  let saw429 = false;
  for (let i = 0; i < 31; i += 1) {
    const r = await req<Annotation>(rlBase, {
      method: "POST",
      token: member.accessToken,
      orgId,
      skipPace: true,
      skipRetry: true,
      body: { kind: "pin", x: 0.01 * (i + 1), y: 0.5, body: `rate-${i}` },
    });
    if (r.status === 429) saw429 = true;
    else assert(r.status === 201, `rate pin ${i} ${r.status} ${r.body.error?.code}`);
  }
  assert(saw429, "annotation POST did not return 429 within 31 writes");
  ok("annotation write rate limit: 429 on route after 30/min (IP)");

  await sleep(2500);
  const entries = await redis.xRange("pm.events", `(${streamStart}`, "+");
  const ours = entries
    .map((e) => JSON.parse(e.message.data!) as { name: string; payload: Record<string, unknown> })
    .filter(
      (e) =>
        (e.name === "discussion_proof_file_uploaded" || e.name === "discussion_proof_annotation_changed") &&
        e.payload.discussionId === topicId,
    );
  assert(ours.some((e) => e.name === "discussion_proof_file_uploaded"), "stream file uploaded");
  assert(ours.some((e) => e.name === "discussion_proof_annotation_changed"), "stream annotation changed");
  const streamText = JSON.stringify(ours);
  assert(!streamText.includes(SECRET_BODY) && !streamText.includes("orgs/"), "stream leak");
  ok(`Redis stream: ${ours.length} discussion_proof_* events (IDs only)`);

  const memberEvents = memberSse.events.filter(
    (e) => e.event.name?.startsWith("discussion_proof_") && e.event.payload?.discussionId === topicId,
  );
  assert(memberEvents.length >= 1, `member sse ${memberEvents.length}`);
  const clientPrivEvents = clientSse.events.filter(
    (e) =>
      e.event.name?.startsWith("discussion_proof_") &&
      e.event.payload?.discussionId === priv.body.data!.id,
  );
  assert(clientPrivEvents.length === 0, "client not on private topic sse");
  memberSse.close();
  clientSse.close();
  ok("SSE: member receives public discussion_proof events; non-participant client gets no private-topic proof events");

  await redis.quit();
  await prisma.$disconnect();

  console.log(`\n${passed} passed`);
  process.exit(0);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
