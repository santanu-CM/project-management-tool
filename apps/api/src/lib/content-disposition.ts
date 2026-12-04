/**
 * `attachment` disposition with an ASCII fallback plus RFC 5987 `filename*`,
 * so any stored filename is safe to place in a response header.
 */
export function attachmentContentDisposition(filename: string): string {
  const clean = filename.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  const fallback =
    clean
      .normalize("NFKD")
      .replace(/[^\x20-\x7e]/g, "")
      .replace(/["\\]/g, "_")
      .trim() || "download";
  const encoded = encodeURIComponent(clean || fallback).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
