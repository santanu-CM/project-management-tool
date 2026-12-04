import { describe, expect, it } from "vitest";
import { loadConfig } from "../../config.js";
import { createS3ObjectStore } from "../../lib/object-store.js";
import { buildAttachmentKey } from "./attachments.files.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const TASK = "00000000-0000-4000-8000-000000000041";

describe("live MinIO object store", () => {
  it("rejects a PUT to a different key using the same presigned URL", async () => {
    const config = loadConfig(process.env);
    const store = createS3ObjectStore(config);
    const attachmentId = "00000000-0000-4000-8000-0000000000aa";
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId,
      filename: "live.png",
    });
    const otherKey = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: "00000000-0000-4000-8000-0000000000bb",
      filename: "live.png",
    });
    const uploadUrl = await store.presignPut({
      key,
      contentType: "image/png",
      byteSize: PNG.length,
      expiresInSeconds: 120,
    });
    const ok = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png", "Content-Length": String(PNG.length) },
      body: PNG,
    });
    expect(ok.status).toBe(200);

    const tampered = uploadUrl.replace(key, otherKey);
    expect(tampered).not.toBe(uploadUrl);
    const stolen = await fetch(tampered, {
      method: "PUT",
      headers: { "Content-Type": "image/png", "Content-Length": String(PNG.length) },
      body: PNG,
    });
    expect(stolen.status).toBeGreaterThanOrEqual(400);
    expect(await store.head(otherKey)).toBeNull();

    const head = await store.head(key);
    expect(head?.contentLength).toBe(PNG.length);
    const prefix = await store.getRange(key, 0, 8);
    expect(prefix?.subarray(0, 8)).toEqual(PNG.subarray(0, 8));
    await store.delete(key);
  });

  it("rejects a GET after the presigned URL expires", async () => {
    const config = loadConfig(process.env);
    const store = createS3ObjectStore(config);
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: "00000000-0000-4000-8000-0000000000cc",
      filename: "expire.png",
    });
    const uploadUrl = await store.presignPut({
      key,
      contentType: "image/png",
      byteSize: PNG.length,
      expiresInSeconds: 60,
    });
    const put = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png", "Content-Length": String(PNG.length) },
      body: PNG,
    });
    expect(put.status).toBe(200);

    const downloadUrl = await store.presignGet({ key, expiresInSeconds: 1 });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const expired = await fetch(downloadUrl);
    expect(expired.status).toBeGreaterThanOrEqual(400);
    await store.delete(key);
  });
});
