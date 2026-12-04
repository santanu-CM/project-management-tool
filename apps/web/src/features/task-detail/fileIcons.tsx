import type { LucideIcon } from "lucide-react";
import { File, FileArchive, FileCode, FileText, FileType, Sheet } from "lucide-react";

export function attachmentTypeIcon(contentType: string, filename: string): LucideIcon {
  const type = contentType.toLowerCase();
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";

  if (type === "application/pdf" || ext === "pdf") {
    return FileText;
  }
  if (
    type.includes("word") ||
    type.includes("msword") ||
    type.includes("officedocument.wordprocessing") ||
    ["doc", "docx", "odt", "rtf"].includes(ext)
  ) {
    return FileType;
  }
  if (
    type.includes("sheet") ||
    type.includes("excel") ||
    type.includes("spreadsheet") ||
    ["xls", "xlsx", "csv", "ods"].includes(ext)
  ) {
    return Sheet;
  }
  if (type.startsWith("text/") || ["md", "txt", "json", "xml", "yml", "yaml"].includes(ext)) {
    return FileCode;
  }
  if (
    type.includes("zip") ||
    type.includes("compressed") ||
    type.includes("octet-stream") ||
    ["zip", "rar", "7z", "tar", "gz", "exe", "msi", "dmg"].includes(ext)
  ) {
    return FileArchive;
  }
  return File;
}
