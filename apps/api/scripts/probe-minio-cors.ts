/**
 * One-off: OPTIONS + Range GET against a presigned view URL (local MinIO CORS check).
 * Run: npx tsx --env-file=.env scripts/probe-minio-cors.ts <taskId> <attachmentId>
 */
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3010";
const PASS = seedPassword();
const orgId = "00000000-0000-4000-8000-000000000011";
const projectId = "00000000-0000-4000-8000-000000000021";

async function main() {
  const [taskId, attachmentId] = process.argv.slice(2);
  if (!taskId || !attachmentId) throw new Error("usage: probe-minio-cors.ts <taskId> <attachmentId>");
  const login = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin-a@acme.example", password: PASS }),
  });
  const { data: auth } = (await login.json()) as { data: { accessToken: string } };
  const proof = await fetch(
    `${API}/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/attachments/${attachmentId}/proof`,
    { headers: { Authorization: `Bearer ${auth.accessToken}`, "X-Org-Id": orgId } },
  ).then((r) => r.json()) as { data: { viewUrl: { url: string } } };
  const url = proof.data.viewUrl.url;
  const opt = await fetch(url, {
    method: "OPTIONS",
    headers: { Origin: "http://localhost:5173", "Access-Control-Request-Method": "GET" },
  });
  const get = await fetch(url, { headers: { Origin: "http://localhost:5173", Range: "bytes=0-99" } });
  console.log(
    JSON.stringify({
      urlHost: new URL(url).host,
      optionsStatus: opt.status,
      optionsAcao: opt.headers.get("access-control-allow-origin"),
      getStatus: get.status,
      contentRange: get.headers.get("content-range"),
      acceptRanges: get.headers.get("accept-ranges"),
      getAcao: get.headers.get("access-control-allow-origin"),
    }),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
