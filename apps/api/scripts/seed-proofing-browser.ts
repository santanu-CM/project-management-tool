/**
 * Proofing browser-verification helper (local dev only).
 *   setup                       -> task + 800×500 PNG uploaded as a Files-section proof
 *   annotate <taskId> <fileId>  -> admin adds a box annotation (live-sync check)
 *   upload <taskId>             -> admin uploads another Files image (live Files list check)
 * Run: npx tsx --env-file=.env scripts/seed-proofing-browser.ts <command> ...
 */
import { deflateSync } from "node:zlib";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3010";
const PASS = seedPassword();

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A mock "landing page" so markers have something recognizable to sit on. */
function mockPng(width: number, height: number, accent: [number, number, number]) {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      let rgb: [number, number, number] = [248, 249, 251];
      if (y < 60) rgb = [24, 90, 232];
      else if (x > 60 && x < 420 && y > 110 && y < 150) rgb = [40, 44, 52];
      else if (x > 60 && x < 360 && y > 170 && y < 190) rgb = [150, 156, 166];
      else if (x > 60 && x < 220 && y > 230 && y < 280) rgb = accent;
      else if (x > 480 && x < 740 && y > 100 && y < 330) rgb = [214, 222, 236];
      else if (y > 380 && ((x > 60 && x < 260) || (x > 300 && x < 500) || (x > 540 && x < 740)) && y < 460) rgb = [232, 236, 242];
      row[1 + x * 3] = rgb[0];
      row[2 + x * 3] = rgb[1];
      row[3 + x * 3] = rgb[2];
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function call<T>(path: string, token: string | null, orgId: string | null, method = "GET", body?: unknown) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (orgId) headers["X-Org-Id"] = orgId;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = (await res.json()) as { data: T; error: { code: string } | null };
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${json.error?.code}`);
  return json.data;
}

async function context() {
  const auth = await call<{ accessToken: string }>("/api/v1/auth/login", null, null, "POST", {
    email: "admin-a@acme.example",
    password: PASS,
  });
  const token = auth.accessToken;
  const orgs = await call<{ organizations: { id: string }[] }>("/api/v1/orgs", token, null);
  const orgId = orgs.organizations[0]!.id;
  const projects = await call<{ projects: { id: string }[] }>(`/api/v1/orgs/${orgId}/projects`, token, orgId);
  const projectId = projects.projects[0]!.id;
  return { token, orgId, projectId, P: `/api/v1/orgs/${orgId}/projects/${projectId}` };
}

/** Minimal valid 2-page PDF for local browser PDF.js checks (no external deps). */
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
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body);
}

async function uploadFile(
  ctx: Awaited<ReturnType<typeof context>>,
  taskId: string,
  filename: string,
  contentType: string,
  bytes: Buffer,
) {
  const T = `${ctx.P}/tasks/${taskId}`;
  const init = await call<{ attachmentId: string; uploadUrl: string; requiredHeaders: Record<string, string> }>(
    `${T}/attachments/uploads`,
    ctx.token,
    ctx.orgId,
    "POST",
    { filename, contentType, byteSize: bytes.length },
  );
  const put = await fetch(init.uploadUrl, { method: "PUT", headers: init.requiredHeaders, body: bytes });
  if (!put.ok) throw new Error(`PUT ${put.status}`);
  return call<{ id: string }>(`${T}/attachments`, ctx.token, ctx.orgId, "POST", {
    attachmentId: init.attachmentId,
    filename,
    contentType,
    byteSize: bytes.length,
    purpose: "files",
  });
}

async function uploadImage(ctx: Awaited<ReturnType<typeof context>>, taskId: string, filename: string, png: Buffer) {
  const T = `${ctx.P}/tasks/${taskId}`;
  return uploadFile(ctx, taskId, filename, "image/png", png);
}

async function main() {
  const [command, a, b] = process.argv.slice(2);
  const ctx = await context();
  if (command === "setup-pdf") {
    const stages = await call<{ stages: { id: string }[] }>(`${ctx.P}/stages`, ctx.token, ctx.orgId);
    const lists = await call<{ taskLists: { id: string }[] }>(`${ctx.P}/task-lists`, ctx.token, ctx.orgId);
    const task = await call<{ id: string }>(`${ctx.P}/tasks`, ctx.token, ctx.orgId, "POST", {
      title: `Browser PDF proof ${new Date().toISOString().slice(11, 19)}`,
      stageId: stages.stages[0]!.id,
      taskListId: lists.taskLists[0]!.id,
    });
    const file = await uploadFile(ctx, task.id, "proof-two-pages.pdf", "application/pdf", mockPdfTwoPages());
    console.log(JSON.stringify({ orgId: ctx.orgId, projectId: ctx.projectId, taskId: task.id, attachmentId: file.id }));
    return;
  }
  if (command === "setup") {
    const stages = await call<{ stages: { id: string }[] }>(`${ctx.P}/stages`, ctx.token, ctx.orgId);
    const lists = await call<{ taskLists: { id: string }[] }>(`${ctx.P}/task-lists`, ctx.token, ctx.orgId);
    const task = await call<{ id: string }>(`${ctx.P}/tasks`, ctx.token, ctx.orgId, "POST", {
      title: `Browser image proof ${new Date().toISOString().slice(11, 19)}`,
      stageId: stages.stages[0]!.id,
      taskListId: lists.taskLists[0]!.id,
    });
    const file = await uploadImage(ctx, task.id, "landing-mock.png", mockPng(800, 500, [16, 185, 129]));
    console.log(JSON.stringify({ orgId: ctx.orgId, projectId: ctx.projectId, taskId: task.id, attachmentId: file.id }));
    return;
  }
  if (command === "annotate" && a && b) {
    const row = await call<{ id: string; number: number }>(
      `${ctx.P}/tasks/${a}/attachments/${b}/annotations`,
      ctx.token,
      ctx.orgId,
      "POST",
      { kind: "rect", x: 0.6, y: 0.2, width: 0.325, height: 0.46, body: "Hero image needs a real product shot (from admin)" },
    );
    console.log(JSON.stringify(row));
    return;
  }
  if (command === "upload" && a) {
    const file = await uploadImage(ctx, a, "landing-mock-v2.png", mockPng(800, 500, [234, 88, 12]));
    console.log(JSON.stringify(file));
    return;
  }
  throw new Error("usage: setup | setup-pdf | annotate <taskId> <fileId> | upload <taskId>");
}

main().catch((error) => {
  console.error("FAIL:", error instanceof Error ? error.message : error);
  process.exit(1);
});
