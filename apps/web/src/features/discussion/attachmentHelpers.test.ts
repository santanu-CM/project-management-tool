import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canSendWithDrafts,
  checkDiscussionFile,
  hasDraggedFiles,
  imageIdBatches,
  isUrlFresh,
  lightboxTarget,
  MAX_URL_BATCH,
  remainingAttachmentSlots,
} from "./attachmentHelpers.ts";

function file(name: string, type: string, size: number) {
  return new File([new Uint8Array(size)], name, { type });
}

describe("checkDiscussionFile", () => {
  it("accepts the allow-listed types and rejects others", () => {
    assert.deepEqual(checkDiscussionFile(file("a.png", "image/png", 10)), {
      ok: true,
      contentType: "image/png",
    });
    assert.deepEqual(checkDiscussionFile(file("a.pdf", "application/pdf", 10)), {
      ok: true,
      contentType: "application/pdf",
    });
    assert.deepEqual(checkDiscussionFile(file("a.svg", "image/svg+xml", 10)), {
      ok: false,
      reason: "type",
    });
    assert.deepEqual(checkDiscussionFile(file("a.exe", "", 10)), { ok: false, reason: "type" });
  });

  it("rejects empty and oversized files", () => {
    assert.deepEqual(checkDiscussionFile(file("a.png", "image/png", 0)), { ok: false, reason: "size" });
    const big = file("a.png", "image/png", 1);
    Object.defineProperty(big, "size", { value: 25 * 1024 * 1024 + 1 });
    assert.deepEqual(checkDiscussionFile(big), { ok: false, reason: "size" });
  });
});

describe("remainingAttachmentSlots", () => {
  it("counts existing plus queued against the cap of 10", () => {
    assert.equal(remainingAttachmentSlots(0, 0), 10);
    assert.equal(remainingAttachmentSlots(4, 3), 3);
    assert.equal(remainingAttachmentSlots(8, 5), 0);
  });
});

describe("canSendWithDrafts", () => {
  const done = { uploading: false, failed: false, uploaded: true };
  it("allows a file-only message once uploads finish", () => {
    assert.equal(canSendWithDrafts("   ", [done]), true);
    assert.equal(canSendWithDrafts("", [{ uploading: true, failed: false, uploaded: false }]), false);
  });
  it("blocks send while a draft failed and needs removal", () => {
    assert.equal(canSendWithDrafts("hi", [done, { uploading: false, failed: true, uploaded: false }]), false);
  });
  it("requires text or a file, counting kept files in edit mode", () => {
    assert.equal(canSendWithDrafts("", []), false);
    assert.equal(canSendWithDrafts("", [], 1), true);
    assert.equal(canSendWithDrafts("text", []), true);
  });
});

describe("imageIdBatches", () => {
  it("collects only images and splits into URL-endpoint batches", () => {
    const attachments = Array.from({ length: MAX_URL_BATCH + 3 }, (_, i) => ({
      id: `img-${i}`,
      contentType: "image/webp",
    }));
    const batches = imageIdBatches([
      { attachments: [{ id: "pdf", contentType: "application/pdf" }] },
      { attachments },
      {},
    ]);
    assert.equal(batches.length, 2);
    assert.equal(batches[0]!.length, MAX_URL_BATCH);
    assert.deepEqual(batches[1], ["img-50", "img-51", "img-52"]);
    assert.ok(!batches.flat().includes("pdf"));
  });
});

describe("isUrlFresh", () => {
  const now = Date.parse("2026-10-01T12:00:00.000Z");
  it("treats a URL as usable only with more than the margin left", () => {
    assert.equal(isUrlFresh("2026-10-01T12:05:00.000Z", now), true);
    assert.equal(isUrlFresh("2026-10-01T12:00:06.000Z", now), true);
    assert.equal(isUrlFresh("2026-10-01T12:00:05.000Z", now), false);
    assert.equal(isUrlFresh("2026-10-01T11:59:00.000Z", now), false);
    assert.equal(isUrlFresh("2026-10-01T12:00:20.000Z", now, 30_000), false);
  });
  it("treats missing or malformed expiry as stale so a fresh URL is requested", () => {
    assert.equal(isUrlFresh(undefined, now), false);
    assert.equal(isUrlFresh("not a date", now), false);
  });
});

describe("lightboxTarget", () => {
  it("moves with arrows and jumps with Home/End", () => {
    assert.equal(lightboxTarget(1, 4, "ArrowRight"), 2);
    assert.equal(lightboxTarget(1, 4, "ArrowLeft"), 0);
    assert.equal(lightboxTarget(2, 4, "Home"), 0);
    assert.equal(lightboxTarget(1, 4, "End"), 3);
  });
  it("does not wrap at either end and ignores other keys", () => {
    assert.equal(lightboxTarget(0, 4, "ArrowLeft"), null);
    assert.equal(lightboxTarget(3, 4, "ArrowRight"), null);
    assert.equal(lightboxTarget(0, 4, "Home"), null);
    assert.equal(lightboxTarget(3, 4, "End"), null);
    assert.equal(lightboxTarget(1, 4, "Enter"), null);
    assert.equal(lightboxTarget(0, 1, "ArrowRight"), null);
    assert.equal(lightboxTarget(0, 0, "End"), null);
  });
});

describe("hasDraggedFiles", () => {
  it("is true only for drags carrying OS files", () => {
    assert.equal(hasDraggedFiles(["Files"]), true);
    assert.equal(hasDraggedFiles(["text/plain", "Files"]), true);
    assert.equal(hasDraggedFiles(["text/plain", "text/html"]), false);
    assert.equal(hasDraggedFiles([]), false);
    assert.equal(hasDraggedFiles(undefined), false);
  });
});
