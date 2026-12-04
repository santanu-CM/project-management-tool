/**
 * Discussion proofing browser acceptance fixture (does not delete existing data).
 * Run: npx tsx --env-file=.env scripts/seed-discussion-proofing-acceptance.ts
 */
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3010";
const PASS = seedPassword();

function mockPdfTwoPages() {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents 6 0 R >>\nendobj\n",
    "5 0 obj\n<< /Length 21 >>\nstream\nBT /F1 18 Tf 40 250 Td (P1) Tj ET\nendstream\nendobj\n",
    "6 0 obj\n<< /Length 21 >>\nstream\nBT /F1 18 Tf 40 250 Td (P2) Tj ET\nendstream\nendobj\n",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body));
    body += obj;
  }
  const xrefStart = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body);
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };
type User = { accessToken: string; user: { id: string } };
type Init = { attachmentId: string; uploadUrl: string; requiredHeaders: Record<string, string> };
type Att = { id: string; version?: number };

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
  return { status: res.status, body: (await res.json()) as Envelope<T> };
}

async function login(email: string): Promise<User> {
  const res = await req<User>("/api/v1/auth/login", { method: "POST", body: { email, password: PASS } });
  if (!res.body.data) throw new Error(`login ${email}`);
  return res.body.data;
}

async function upload(
  user: User,
  orgId: string,
  topicBase: string,
  filename: string,
  contentType: string,
  bytes: Buffer,
) {
  const init = await req<Init>(`${topicBase}/attachments/uploads`, {
    method: "POST",
    token: user.accessToken,
    orgId,
    body: { filename, contentType, byteSize: bytes.length },
  });
  if (init.status !== 201) throw new Error(`init ${filename}`);
  await fetch(init.body.data!.uploadUrl, { method: "PUT", headers: init.body.data!.requiredHeaders, body: bytes });
  const done = await req<Att>(`${topicBase}/attachments`, {
    method: "POST",
    token: user.accessToken,
    orgId,
    body: {
      attachmentId: init.body.data!.attachmentId,
      filename,
      contentType,
      byteSize: bytes.length,
    },
  });
  if (done.status !== 201) throw new Error(`complete ${filename}`);
  return done.body.data!;
}

async function uploadVersion(user: User, orgId: string, topicBase: string, fromId: string, filename: string) {
  const init = await req<Init>(`${topicBase}/attachments/${fromId}/versions/uploads`, {
    method: "POST",
    token: user.accessToken,
    orgId,
    body: { filename, contentType: "image/png", byteSize: PNG.length },
  });
  if (init.status !== 200) throw new Error("version init");
  await fetch(init.body.data!.uploadUrl, { method: "PUT", headers: init.body.data!.requiredHeaders, body: PNG });
  const done = await req<Att>(`${topicBase}/attachments/${fromId}/versions`, {
    method: "POST",
    token: user.accessToken,
    orgId,
    body: {
      attachmentId: init.body.data!.attachmentId,
      filename,
      contentType: "image/png",
      byteSize: PNG.length,
    },
  });
  if (done.status !== 201) throw new Error("version complete");
  return done.body.data!;
}

async function main() {
  const member = await login("member-a@acme.example");
  const client = await login("client-a@acme.example");
  const admin = await login("admin-a@acme.example");
  const orgId = (await req<{ organizations: { id: string }[] }>("/api/v1/orgs", { token: member.accessToken })).body
    .data!.organizations[0]!.id;
  const projectId = (
    await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgId}/projects`, { token: member.accessToken, orgId })
  ).body.data!.projects[0]!.id;
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
  const runId = Date.now();
  const web = (discussionId: string, attId: string) =>
    `http://127.0.0.1:5173/projects/${projectId}/discussion/${discussionId}/proof/${attId}`;

  const pub = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `G Accept ${runId}` },
  });
  const pubId = pub.body.data!.id;
  const P = `${base}/${pubId}`;
  const imgV1 = await upload(member, orgId, P, `g-acc-v1-${runId}.png`, "image/png", PNG);
  const pdf = await upload(member, orgId, P, `g-acc-${runId}.pdf`, "application/pdf", mockPdfTwoPages());
  await req(`${P}/messages`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "Proof acceptance", attachmentIds: [imgV1.id, pdf.id] },
  });
  await req(`${P}/attachments/${imgV1.id}/annotations`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { kind: "pin", x: 0.5, y: 0.5, body: "v1 marker" },
  });
  const imgV2 = await uploadVersion(member, orgId, P, imgV1.id, `g-acc-v2-${runId}.png`);

  const priv = await req<{ id: string }>(base, {
    method: "POST",
    token: admin.accessToken,
    orgId,
    body: { title: `G Accept Private ${runId}`, visibility: "private", participantUserIds: [member.user.id] },
  });
  const privId = priv.body.data!.id;
  const PR = `${base}/${privId}`;
  const privImg = await upload(member, orgId, PR, `g-acc-priv-${runId}.png`, "image/png", PNG);
  await req(`${PR}/messages`, {
    method: "POST",
    token: member.accessToken,
    orgId,
    body: { body: "private", attachmentIds: [privImg.id] },
  });

  console.log(
    JSON.stringify(
      {
        projectId,
        discussionPage: `http://127.0.0.1:5173/projects/${projectId}/discussion/${pubId}`,
        imageProofLatest: web(pubId, imgV2.id),
        imageProofV1: web(pubId, imgV1.id),
        pdfProof: web(pubId, pdf.id),
        privateProofClientShould404: web(privId, privImg.id),
        credentials: { member: "member-a@acme.example", client: "client-a@acme.example", password: PASS },
      },
      null,
      2,
    ),
  );
}

void main();
