import { parse } from "csv-parse/sync";
import type { ColumnMapping } from "./imports.constants.js";

export type ParsedCsv = {
  headers: string[];
  /** All data rows (never truncated). Caller enforces MAX_IMPORT_DATA_ROWS. */
  rows: string[][];
};

export function sanitizeImportFilename(filename: string): string {
  const base = filename.replace(/\\/g, "/").split("/").pop() ?? "import.csv";
  const cleaned = base.replace(/[^\w.\-()+ ]+/g, "_").trim();
  const withExt = cleaned.toLowerCase().endsWith(".csv") ? cleaned : `${cleaned || "import"}.csv`;
  return withExt.slice(0, 180) || "import.csv";
}

export function parseTeamMembersCsv(buffer: Buffer): ParsedCsv {
  let text = buffer.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  // Reject obvious binary / non-text payloads
  if (buffer.includes(0)) {
    throw new Error("BINARY_CONTENT");
  }

  let records: string[][];
  try {
    records = parse(text, {
      columns: false,
      skip_empty_lines: true,
      relax_column_count: true,
      trim: true,
      bom: true,
    }) as string[][];
  } catch {
    throw new Error("PARSE_ERROR");
  }

  if (records.length === 0) {
    throw new Error("EMPTY_FILE");
  }

  const headers = records[0].map((cell) => String(cell ?? "").trim());
  if (headers.length === 0 || headers.every((h) => h === "")) {
    throw new Error("MISSING_HEADERS");
  }

  const rows = records.slice(1).map((row) => {
    const cells = row.map((cell) => String(cell ?? "").trim());
    while (cells.length < headers.length) {
      cells.push("");
    }
    return cells.slice(0, headers.length);
  });

  return { headers, rows };
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

const EMAIL_ALIASES = new Set(["email", "e mail", "work email", "mail"]);
const NAME_ALIASES = new Set(["name", "full name", "display name", "member name"]);
const ROLE_ALIASES = new Set(["role", "org role", "organization role", "permission"]);

export function suggestTeamMembersMapping(headers: string[]): ColumnMapping {
  let email: string | undefined;
  let name: string | undefined;
  let role: string | undefined;

  for (const header of headers) {
    const norm = normalizeHeader(header);
    if (!email && EMAIL_ALIASES.has(norm)) {
      email = header;
      continue;
    }
    if (!name && NAME_ALIASES.has(norm)) {
      name = header;
      continue;
    }
    if (!role && ROLE_ALIASES.has(norm)) {
      role = header;
    }
  }

  if (!email) {
    // Fallback: first header that looks like email
    email = headers.find((h) => normalizeHeader(h).includes("email")) ?? headers[0];
  }

  return {
    email,
    ...(name ? { name } : {}),
    ...(role ? { role } : {}),
  };
}

export function columnIndex(headers: string[], column: string): number {
  return headers.findIndex((header) => header === column);
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
