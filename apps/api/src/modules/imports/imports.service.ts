import { randomUUID } from "node:crypto";
import type { OrgRole } from "@prisma/client";
import { AppError, ErrorCode } from "../../errors.js";
import type { Clock } from "../../lib/crypto.js";
import type { ObjectStore } from "../../lib/object-store.js";
import {
  ALLOWED_IMPORT_CONTENT_TYPES,
  IMPORT_PRESIGN_PUT_SECONDS,
  IMPORT_SAMPLE_ROW_COUNT,
  IMPORT_SOURCE_TEAM_MEMBERS_CSV,
  MANAGER_ASSIGNABLE_ROLES,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_DATA_ROWS,
  ORG_ROLES,
  type ColumnMapping,
  type ImportBatchSummary,
  type ImportPhase,
} from "./imports.constants.js";
import {
  columnIndex,
  isValidEmail,
  parseTeamMembersCsv,
  sanitizeImportFilename,
  suggestTeamMembersMapping,
} from "./imports.csv.js";
import type { ImportBatchRecord, ImportsRepository } from "./imports.repository.js";

export type Actor = {
  orgId: string;
  userId: string;
  role: OrgRole;
};

export type IdGenerator = {
  uuid: () => string;
};

export const systemIdGenerator: IdGenerator = {
  uuid: () => randomUUID(),
};

export type PreviewRowStatus = "valid" | "skipped" | "failed";

export type PreviewRow = {
  rowNumber: number;
  status: PreviewRowStatus;
  reason?: string;
  email?: string;
  name?: string;
  role?: OrgRole;
};

/** Batches wait here until processing is enqueued. */
export const SLICE1_PROCESSING_NOTE =
  "Ready for processing queue - not started. Top-level status remains pending until a worker picks this up.";

function buildImportKey(orgId: string, batchId: string, filename: string): string {
  return `orgs/${orgId}/imports/${batchId}/${filename}`;
}

function toPublicBatch(row: ImportBatchRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    uploadedByUserId: row.uploadedByUserId,
    source: row.source,
    status: row.status,
    fileReference: row.fileReference,
    summary: row.summary,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function requireAdminOrManager(role: OrgRole): void {
  if (role !== "admin" && role !== "manager") {
    throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient permissions", 403);
  }
}

function isAllowedContentType(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const base = value.split(";")[0]?.trim().toLowerCase() ?? "";
  return (ALLOWED_IMPORT_CONTENT_TYPES as readonly string[]).includes(base);
}

function isOrgRole(value: string): value is OrgRole {
  return (ORG_ROLES as readonly string[]).includes(value);
}

function canAssignRole(actorRole: OrgRole, target: OrgRole): boolean {
  if (actorRole === "admin") {
    return true;
  }
  if (actorRole === "manager") {
    return (MANAGER_ASSIGNABLE_ROLES as readonly OrgRole[]).includes(target);
  }
  return false;
}

function assertMappingColumns(headers: string[], mapping: ColumnMapping): void {
  if (!headers.includes(mapping.email)) {
    throw new AppError(
      ErrorCode.IMPORT_MAPPING_INVALID,
      "Mapped email column was not found in the CSV headers",
      400,
    );
  }
  if (mapping.name && !headers.includes(mapping.name)) {
    throw new AppError(
      ErrorCode.IMPORT_MAPPING_INVALID,
      "Mapped name column was not found in the CSV headers",
      400,
    );
  }
  if (mapping.role && !headers.includes(mapping.role)) {
    throw new AppError(
      ErrorCode.IMPORT_MAPPING_INVALID,
      "Mapped role column was not found in the CSV headers",
      400,
    );
  }
}

function requirePhase(summary: ImportBatchSummary, allowed: ImportPhase[]): void {
  if (!allowed.includes(summary.phase)) {
    throw new AppError(
      ErrorCode.IMPORT_INVALID_PHASE,
      `Import batch is in phase "${summary.phase}", which is not valid for this step`,
      409,
    );
  }
}

export class ImportsService {
  constructor(
    private readonly repo: ImportsRepository,
    private readonly store: ObjectStore,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async createUploadUrl(
    actor: Actor,
    input: { filename: string; contentType: string; byteSize: number; source: string },
  ) {
    requireAdminOrManager(actor.role);
    if (input.source !== IMPORT_SOURCE_TEAM_MEMBERS_CSV) {
      throw new AppError(ErrorCode.IMPORT_SOURCE_UNSUPPORTED, "Unsupported import source", 400);
    }
    if (input.byteSize > MAX_IMPORT_BYTES) {
      throw new AppError(ErrorCode.IMPORT_TOO_LARGE, "Import file exceeds size limit", 400);
    }
    if (!isAllowedContentType(input.contentType)) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Unsupported content type for import", 400);
    }

    const batchId = this.ids.uuid();
    const safeFilename = sanitizeImportFilename(input.filename);
    const fileReference = buildImportKey(actor.orgId, batchId, safeFilename);
    const summary: ImportBatchSummary = {
      phase: "awaiting_upload",
      originalFilename: safeFilename,
      contentType: input.contentType,
      byteSize: input.byteSize,
    };

    const batch = await this.repo.createBatch({
      id: batchId,
      orgId: actor.orgId,
      uploadedByUserId: actor.userId,
      source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
      fileReference,
      summary,
    });

    const uploadUrl = await this.store.presignPut({
      key: fileReference,
      contentType: input.contentType,
      byteSize: input.byteSize,
      expiresInSeconds: IMPORT_PRESIGN_PUT_SECONDS,
    });
    const expiresAt = new Date(this.clock.now().getTime() + IMPORT_PRESIGN_PUT_SECONDS * 1000).toISOString();

    return {
      batchId: batch.id,
      uploadUrl,
      fileReference,
      requiredHeaders: {
        "Content-Type": input.contentType,
        "Content-Length": String(input.byteSize),
      },
      expiresAt,
      batch: toPublicBatch(batch),
    };
  }

  async parseBatch(actor: Actor, batchId: string) {
    requireAdminOrManager(actor.role);
    const batch = await this.requireBatch(actor.orgId, batchId);
    requirePhase(batch.summary, ["awaiting_upload", "parsed"]);

    const head = await this.store.head(batch.fileReference);
    if (!head) {
      throw new AppError(ErrorCode.IMPORT_FILE_MISSING, "Uploaded import file was not found", 404);
    }
    if (head.contentLength > MAX_IMPORT_BYTES) {
      throw new AppError(ErrorCode.IMPORT_TOO_LARGE, "Import file exceeds size limit", 400);
    }
    if (head.contentType && !isAllowedContentType(head.contentType)) {
      throw new AppError(ErrorCode.IMPORT_PARSE_FAILED, "Uploaded object has an unsupported content type", 400);
    }

    const bytes = await this.store.get(batch.fileReference);
    if (!bytes) {
      throw new AppError(ErrorCode.IMPORT_FILE_MISSING, "Uploaded import file was not found", 404);
    }

    let parsed;
    try {
      parsed = parseTeamMembersCsv(bytes);
    } catch (error) {
      const code = error instanceof Error ? error.message : "PARSE_ERROR";
      throw new AppError(
        ErrorCode.IMPORT_PARSE_FAILED,
        code === "EMPTY_FILE" || code === "MISSING_HEADERS"
          ? "CSV must include a header row and at least one data row"
          : "CSV could not be parsed",
        400,
      );
    }

    // Explicit rejection - never silently truncate past the cap.
    if (parsed.rows.length > MAX_IMPORT_DATA_ROWS) {
      throw new AppError(
        ErrorCode.IMPORT_TOO_MANY_ROWS,
        `CSV has ${parsed.rows.length} data rows; maximum is ${MAX_IMPORT_DATA_ROWS}. Split the file and try again.`,
        400,
      );
    }

    const suggestedMapping = suggestTeamMembersMapping(parsed.headers);
    const summary: ImportBatchSummary = {
      ...batch.summary,
      phase: "parsed",
      headers: parsed.headers,
      sampleRows: parsed.rows.slice(0, IMPORT_SAMPLE_ROW_COUNT),
      suggestedMapping,
      byteSize: head.contentLength,
      contentType: head.contentType ?? batch.summary.contentType,
      // Clear prior confirm fields if re-parsing
      mapping: undefined,
      previewCounts: undefined,
      processingNote: undefined,
    };

    const updated = await this.repo.updateBatch(actor.orgId, batchId, { summary });
    return {
      batch: toPublicBatch(updated),
      headers: parsed.headers,
      sampleRows: summary.sampleRows,
      suggestedMapping,
      rowCount: parsed.rows.length,
    };
  }

  async previewBatch(actor: Actor, batchId: string, mapping: ColumnMapping) {
    requireAdminOrManager(actor.role);
    const batch = await this.requireBatch(actor.orgId, batchId);
    requirePhase(batch.summary, ["parsed", "confirmed"]);
    const headers = batch.summary.headers;
    if (!headers || headers.length === 0) {
      throw new AppError(ErrorCode.IMPORT_INVALID_PHASE, "Batch has no parsed headers yet", 409);
    }
    assertMappingColumns(headers, mapping);

    const { rows: previewRows, counts } = await this.runValidation(actor, batch, mapping);
    return { rows: previewRows, counts };
  }

  async confirmBatch(actor: Actor, batchId: string, mapping: ColumnMapping) {
    requireAdminOrManager(actor.role);
    const batch = await this.requireBatch(actor.orgId, batchId);
    requirePhase(batch.summary, ["parsed"]);
    const headers = batch.summary.headers;
    if (!headers || headers.length === 0) {
      throw new AppError(ErrorCode.IMPORT_INVALID_PHASE, "Batch has no parsed headers yet", 409);
    }
    assertMappingColumns(headers, mapping);

    const { counts } = await this.runValidation(actor, batch, mapping);

    const summary: ImportBatchSummary = {
      ...batch.summary,
      phase: "confirmed",
      mapping,
      previewCounts: counts,
      processingNote: SLICE1_PROCESSING_NOTE,
    };

    // Confirming does not enqueue a worker, write import_batch_rows or create invites.
    // Top-level status stays "pending" so a consumer can pick up ready batches.
    const updated = await this.repo.updateBatch(actor.orgId, batchId, { summary });
    if (updated.status !== "pending") {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "Import batch status unexpectedly changed", 500);
    }

    return { batch: toPublicBatch(updated) };
  }

  async getBatch(actor: Actor, batchId: string) {
    requireAdminOrManager(actor.role);
    const batch = await this.requireBatch(actor.orgId, batchId);
    return { batch: toPublicBatch(batch) };
  }

  private async requireBatch(orgId: string, batchId: string): Promise<ImportBatchRecord> {
    const batch = await this.repo.findBatch(orgId, batchId);
    if (!batch) {
      throw new AppError(ErrorCode.IMPORT_NOT_FOUND, "Import batch not found", 404);
    }
    return batch;
  }

  private async loadParsedRows(batch: ImportBatchRecord): Promise<string[][]> {
    const bytes = await this.store.get(batch.fileReference);
    if (!bytes) {
      throw new AppError(ErrorCode.IMPORT_FILE_MISSING, "Uploaded import file was not found", 404);
    }
    let parsed;
    try {
      parsed = parseTeamMembersCsv(bytes);
    } catch {
      throw new AppError(ErrorCode.IMPORT_PARSE_FAILED, "CSV could not be parsed", 400);
    }
    if (parsed.rows.length > MAX_IMPORT_DATA_ROWS) {
      throw new AppError(
        ErrorCode.IMPORT_TOO_MANY_ROWS,
        `CSV has ${parsed.rows.length} data rows; maximum is ${MAX_IMPORT_DATA_ROWS}. Split the file and try again.`,
        400,
      );
    }
    return parsed.rows;
  }

  private async runValidation(
    actor: Actor,
    batch: ImportBatchRecord,
    mapping: ColumnMapping,
  ): Promise<{ rows: PreviewRow[]; counts: { valid: number; skipped: number; failed: number } }> {
    const headers = batch.summary.headers!;
    const dataRows = await this.loadParsedRows(batch);
    const emailIdx = columnIndex(headers, mapping.email);
    const nameIdx = mapping.name ? columnIndex(headers, mapping.name) : -1;
    const roleIdx = mapping.role ? columnIndex(headers, mapping.role) : -1;

    const members = await this.repo.listMemberEmails(batch.orgId);
    const memberEmails = new Set(members.map((m) => m.email.trim().toLowerCase()));
    const pendingInvites = await this.repo.listPendingInviteEmails(batch.orgId);
    const pendingEmails = new Set(pendingInvites.map((email) => email.trim().toLowerCase()));

    const seenInFile = new Set<string>();
    const rows: PreviewRow[] = [];
    const counts = { valid: 0, skipped: 0, failed: 0 };

    for (let i = 0; i < dataRows.length; i++) {
      const rowNumber = i + 2; // 1-based file line after header
      const cells = dataRows[i];
      const emailRaw = (cells[emailIdx] ?? "").trim();
      const nameRaw = nameIdx >= 0 ? (cells[nameIdx] ?? "").trim() : "";
      const roleRaw = roleIdx >= 0 ? (cells[roleIdx] ?? "").trim() : "";
      const roleValue = roleRaw === "" ? "member" : roleRaw.toLowerCase();

      if (!emailRaw) {
        rows.push({ rowNumber, status: "failed", reason: "EMAIL_REQUIRED" });
        counts.failed += 1;
        continue;
      }
      if (!isValidEmail(emailRaw)) {
        rows.push({ rowNumber, status: "failed", reason: "EMAIL_INVALID", email: emailRaw });
        counts.failed += 1;
        continue;
      }

      const emailKey = emailRaw.toLowerCase();

      if (!isOrgRole(roleValue)) {
        rows.push({
          rowNumber,
          status: "failed",
          reason: "ROLE_INVALID",
          email: emailRaw,
          ...(nameRaw ? { name: nameRaw } : {}),
        });
        counts.failed += 1;
        continue;
      }

      if (!canAssignRole(actor.role, roleValue)) {
        rows.push({
          rowNumber,
          status: "failed",
          reason: "ROLE_NOT_ALLOWED",
          email: emailRaw,
          role: roleValue,
          ...(nameRaw ? { name: nameRaw } : {}),
        });
        counts.failed += 1;
        continue;
      }

      if (memberEmails.has(emailKey)) {
        rows.push({
          rowNumber,
          status: "skipped",
          reason: "ALREADY_MEMBER",
          email: emailRaw,
          role: roleValue,
          ...(nameRaw ? { name: nameRaw } : {}),
        });
        counts.skipped += 1;
        continue;
      }

      if (pendingEmails.has(emailKey)) {
        rows.push({
          rowNumber,
          status: "skipped",
          reason: "INVITE_ALREADY_PENDING",
          email: emailRaw,
          role: roleValue,
          ...(nameRaw ? { name: nameRaw } : {}),
        });
        counts.skipped += 1;
        continue;
      }

      if (seenInFile.has(emailKey)) {
        rows.push({
          rowNumber,
          status: "skipped",
          reason: "DUPLICATE_IN_FILE",
          email: emailRaw,
          role: roleValue,
          ...(nameRaw ? { name: nameRaw } : {}),
        });
        counts.skipped += 1;
        continue;
      }

      seenInFile.add(emailKey);
      rows.push({
        rowNumber,
        status: "valid",
        email: emailRaw,
        role: roleValue,
        ...(nameRaw ? { name: nameRaw } : {}),
      });
      counts.valid += 1;
    }

    return { rows, counts };
  }
}
