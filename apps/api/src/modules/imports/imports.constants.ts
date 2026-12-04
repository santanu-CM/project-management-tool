import type { OrgRole } from "@prisma/client";

export const IMPORT_SOURCE_TEAM_MEMBERS_CSV = "team_members_csv" as const;

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
/** Max data rows (excluding header). Over this -> IMPORT_TOO_MANY_ROWS (never truncate). */
export const MAX_IMPORT_DATA_ROWS = 2000;
export const IMPORT_SAMPLE_ROW_COUNT = 5;
export const IMPORT_PRESIGN_PUT_SECONDS = 15 * 60;

export const ALLOWED_IMPORT_CONTENT_TYPES = [
  "text/csv",
  "text/plain",
  "application/csv",
  "application/vnd.ms-excel",
] as const;

export type ImportPhase = "awaiting_upload" | "parsed" | "confirmed";

export type ColumnMapping = {
  email: string;
  name?: string;
  role?: string;
};

export type ImportBatchSummary = {
  phase: ImportPhase;
  originalFilename?: string;
  contentType?: string;
  byteSize?: number;
  headers?: string[];
  sampleRows?: string[][];
  suggestedMapping?: ColumnMapping;
  mapping?: ColumnMapping;
  previewCounts?: { valid: number; skipped: number; failed: number };
  /** Set when processing is enqueued; absent means not started. */
  processingNote?: string;
};

export const ORG_ROLES: readonly OrgRole[] = ["admin", "manager", "member", "client"];
export const MANAGER_ASSIGNABLE_ROLES: readonly OrgRole[] = ["manager", "member", "client"];
