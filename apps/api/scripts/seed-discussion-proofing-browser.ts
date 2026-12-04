/**
 * Browser fixture for discussion proofing - one public topic with linked PNG + PDF (v1).
 * Run: npx tsx --env-file=.env scripts/seed-discussion-proofing-browser.ts
 * Prints proof URLs for manual / MCP browser checks.
 */
import { PrismaClient } from "@prisma/client";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3010";
const PASS = seedPassword();
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };
type Init = { attachmentId: string; uploadUrl: string; requiredHeaders: Record<string, string> };
type Att = { id: string };
type Msg = { id: string };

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

async function login(email: string) {
  const res = await req<{ accessToken: string }>("/api/v1/auth/login", {
    method: "POST",
    body: { email, password: PASS },
  });
  if (!res.body.data?.accessToken) throw new Error(`login ${email}`);
  return res.body.data.accessToken;
}

async function upload(
  token: string,
  orgId: string,
  topicBase: string,
  filename: string,
  contentType: string,
  bytes: Buffer,
) {
  const init = await req<Init>(`${topicBase}/attachments/uploads`, {
    method: "POST",
    token,
    orgId,
    body: { filename, contentType, byteSize: bytes.length },
  });
  if (init.status !== 201) throw new Error(`init ${filename} ${init.status}`);
  await fetch(init.body.data!.uploadUrl, {
    method: "PUT",
    headers: init.body.data!.requiredHeaders,
    body: bytes,
  });
  const done = await req<Att>(`${topicBase}/attachments`, {
    method: "POST",
    token,
    orgId,
    body: {
      attachmentId: init.body.data!.attachmentId,
      filename,
      contentType,
      byteSize: bytes.length,
    },
  });
  if (done.status !== 201) throw new Error(`complete ${filename}`);
  return done.body.data!.id;
}

async function main() {
  const token = await login("member-a@acme.example");
  const orgs = await req<{ organizations: { id: string }[] }>("/api/v1/orgs", { token });
  const orgId = orgs.body.data!.organizations[0]!.id;
  const projects = await req<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgId}/projects`, { token, orgId });
  const projectId = projects.body.data!.projects[0]!.id;
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
  const runId = Date.now();
  const topic = await req<{ id: string }>(base, {
    method: "POST",
    token,
    orgId,
    body: { title: `G Browser ${runId}` },
  });
  const T = `${base}/${topic.body.data!.id}`;
  const pngId = await upload(token, orgId, T, `g-browser-${runId}.png`, "image/png", PNG);
  const pdfId = await upload(token, orgId, T, `g-browser-${runId}.pdf`, "application/pdf", PDF);
  await req<Msg>(`${T}/messages`, {
    method: "POST",
    token,
    orgId,
    body: { body: "Proof browser fixtures", attachmentIds: [pngId, pdfId] },
  });
  const web = (attId: string) =>
    `http://127.0.0.1:5173/projects/${projectId}/discussion/${topic.body.data!.id}/proof/${attId}`;
  console.log(JSON.stringify({ projectId, discussionId: topic.body.data!.id, imageUrl: web(pngId), pdfUrl: web(pdfId) }, null, 2));
}

void main();
