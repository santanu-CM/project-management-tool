import { declaredContentType, isImageAttachmentType, MAX_ATTACHMENT_BYTES } from "../task-detail/files";

export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_URL_BATCH = 50;

export type FileCheck = { ok: true; contentType: string } | { ok: false; reason: "type" | "size" };

/** Same allow-list and size cap as the API; the server re-checks contents after upload. */
export function checkDiscussionFile(file: File): FileCheck {
  const contentType = declaredContentType(file);
  if (!contentType) return { ok: false, reason: "type" };
  if (file.size < 1 || file.size > MAX_ATTACHMENT_BYTES) return { ok: false, reason: "size" };
  return { ok: true, contentType };
}

/** How many more files fit, given what is already on the message plus queued drafts. */
export function remainingAttachmentSlots(existing: number, queued: number): number {
  return Math.max(0, MAX_ATTACHMENTS_PER_MESSAGE - existing - queued);
}

export type DraftState = { uploading: boolean; failed: boolean; uploaded: boolean };

/**
 * Send is allowed when nothing is still uploading or failed, and the message
 * would have text or at least one file.
 */
export function canSendWithDrafts(body: string, drafts: DraftState[], keptFiles = 0): boolean {
  if (drafts.some((d) => d.uploading || d.failed)) return false;
  const files = keptFiles + drafts.filter((d) => d.uploaded).length;
  return body.trim().length > 0 || files > 0;
}

/** Image attachment ids on these messages, in batches the URL endpoint accepts. */
export function imageIdBatches(
  messages: { attachments?: { id: string; contentType: string }[] }[],
): string[][] {
  const ids = messages.flatMap((m) =>
    (m.attachments ?? []).filter((a) => isImageAttachmentType(a.contentType)).map((a) => a.id),
  );
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += MAX_URL_BATCH) {
    batches.push(ids.slice(i, i + MAX_URL_BATCH));
  }
  return batches;
}

/**
 * A presigned URL is usable if it still has `marginMs` left. Storage checks
 * expiry when the request starts, so a few seconds covers clock skew; the
 * margin must stay well below the configured URL lifetime.
 */
export function isUrlFresh(expiresAt: string | undefined, nowMs: number, marginMs = 5_000): boolean {
  if (!expiresAt) return false;
  const expires = Date.parse(expiresAt);
  return Number.isFinite(expires) && expires - nowMs > marginMs;
}

/** Lightbox index after a navigation key, or null when the key does not move (ends do not wrap). */
export function lightboxTarget(index: number, count: number, key: string): number | null {
  if (count < 1) return null;
  let next: number;
  switch (key) {
    case "ArrowLeft":
      next = index - 1;
      break;
    case "ArrowRight":
      next = index + 1;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = count - 1;
      break;
    default:
      return null;
  }
  if (next < 0 || next >= count || next === index) return null;
  return next;
}

/** True when a drag carries OS files (not text or an in-page element). */
export function hasDraggedFiles(types: readonly string[] | DOMStringList | undefined | null): boolean {
  if (!types) return false;
  return Array.from(types as ArrayLike<string>).includes("Files");
}

export function formatBytes(bytes: number, locale?: string): string {
  const units = ["byte", "kilobyte", "megabyte"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: units[unit],
    unitDisplay: "short",
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value);
}
