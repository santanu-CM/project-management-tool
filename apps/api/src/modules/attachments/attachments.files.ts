export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const ALLOWED_CONTENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
] as const;

export type AllowedContentType = (typeof ALLOWED_CONTENT_TYPES)[number];

export function isAllowedContentType(value: string): value is AllowedContentType {
  return (ALLOWED_CONTENT_TYPES as readonly string[]).includes(value);
}

export function sanitizeFilename(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const trimmed = base.normalize("NFC").trim();
  const safe = trimmed.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").replace(/_{2,}/g, "_");
  const cut = safe.slice(0, 180);
  return cut.length > 0 ? cut : "file";
}

export function buildAttachmentKey(input: {
  orgId: string;
  projectId: string;
  taskId: string;
  attachmentId: string;
  filename: string;
}): string {
  return `orgs/${input.orgId}/projects/${input.projectId}/tasks/${input.taskId}/${input.attachmentId}/${sanitizeFilename(input.filename)}`;
}

export function sniffContentType(bytes: Buffer): AllowedContentType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (bytes.length >= 6) {
    const header = bytes.subarray(0, 6).toString("ascii");
    if (header === "GIF87a" || header === "GIF89a") {
      return "image/gif";
    }
  }
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString("ascii") === "%PDF") {
    return "application/pdf";
  }
  return null;
}
