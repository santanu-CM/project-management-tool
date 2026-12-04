export function formatInstant(iso: string, timeZone: string, locale = "en-US"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, {
    timeZone: timeZone || "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const rest = safe % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m`;
  }
  return `${rest}s`;
}

export const ALLOWED_ATTACHMENT_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf"] as const;
export const IMAGE_ATTACHMENT_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const EXT_TYPES: Record<string, (typeof ALLOWED_ATTACHMENT_TYPES)[number]> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf",
};

export function declaredContentType(file: File): (typeof ALLOWED_ATTACHMENT_TYPES)[number] | null {
  if ((ALLOWED_ATTACHMENT_TYPES as readonly string[]).includes(file.type)) {
    return file.type as (typeof ALLOWED_ATTACHMENT_TYPES)[number];
  }
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXT_TYPES[ext] ?? null;
}

export function isImageAttachmentType(type: string): boolean {
  return (IMAGE_ATTACHMENT_TYPES as readonly string[]).includes(type);
}

export function clipboardImageFiles(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) {
    return [];
  }
  const fromFiles = Array.from(clipboardData.files).filter((file) => {
    const declared = declaredContentType(file);
    return Boolean(declared && isImageAttachmentType(declared));
  });
  if (fromFiles.length > 0) {
    return fromFiles;
  }
  return Array.from(clipboardData.items)
    .filter((item) => item.kind === "file" && isImageAttachmentType(item.type))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
}
