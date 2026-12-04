import { describe, expect, it } from "vitest";
import type { ImportBatchStatus, OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { ObjectStore } from "../../lib/object-store.js";
import {
  IMPORT_SOURCE_TEAM_MEMBERS_CSV,
  MAX_IMPORT_DATA_ROWS,
  type ImportBatchSummary,
} from "./imports.constants.js";
import type { ImportBatchRecord, ImportsRepository, OrgMemberEmailRef } from "./imports.repository.js";
import { ImportsService, SLICE1_PROCESSING_NOTE } from "./imports.service.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MANAGER = "00000000-0000-4000-8000-000000000005";
const BATCH = "00000000-0000-4000-8000-0000000000aa";
const NOW = new Date("2026-09-24T12:00:00.000Z");

class FakeStore implements ObjectStore {
  objects = new Map<string, { bytes: Buffer; contentType: string }>();

  async presignPut(input: { key: string; contentType: string; byteSize: number; expiresInSeconds: number }) {
    return `https://minio.test/${input.key}?sig=put&len=${input.byteSize}&type=${encodeURIComponent(input.contentType)}&exp=${input.expiresInSeconds}`;
  }
  async presignGet(input: { key: string; expiresInSeconds: number }) {
    return `https://minio.test/${input.key}?sig=get&exp=${input.expiresInSeconds}`;
  }
  async head(key: string) {
    const row = this.objects.get(key);
    if (!row) {
      return null;
    }
    return { contentLength: row.bytes.length, contentType: row.contentType };
  }
  async get(key: string) {
    return this.objects.get(key)?.bytes ?? null;
  }
  async getRange() {
    return null;
  }
  async delete() {}

  put(key: string, csv: string, contentType = "text/csv") {
    this.objects.set(key, { bytes: Buffer.from(csv, "utf8"), contentType });
  }
}

class FakeRepo implements ImportsRepository {
  batches: ImportBatchRecord[] = [];
  members: OrgMemberEmailRef[] = [];
  pendingInviteEmails: string[] = [];
  rowCounts = new Map<string, number>();

  async createBatch(input: {
    id: string;
    orgId: string;
    uploadedByUserId: string;
    source: string;
    fileReference: string;
    summary: ImportBatchSummary;
  }) {
    const row: ImportBatchRecord = {
      id: input.id,
      orgId: input.orgId,
      projectId: null,
      uploadedByUserId: input.uploadedByUserId,
      source: input.source,
      status: "pending",
      fileReference: input.fileReference,
      summary: input.summary,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.batches.push(row);
    return row;
  }

  async findBatch(orgId: string, batchId: string) {
    return this.batches.find((row) => row.id === batchId && row.orgId === orgId) ?? null;
  }

  async updateBatch(orgId: string, batchId: string, data: { summary: ImportBatchSummary }) {
    const row = await this.findBatch(orgId, batchId);
    if (!row) {
      throw new Error("missing");
    }
    row.summary = data.summary;
    row.updatedAt = NOW;
    return row;
  }

  async listMemberEmails(orgId: string) {
    void orgId;
    return this.members;
  }

  async listPendingInviteEmails(orgId: string) {
    void orgId;
    return this.pendingInviteEmails;
  }

  async countBatchRows(orgId: string, batchId: string) {
    return this.rowCounts.get(`${orgId}:${batchId}`) ?? 0;
  }
}

function serviceOf(repo: FakeRepo, store: FakeStore, id = BATCH) {
  return new ImportsService(
    repo,
    store,
    { now: () => NOW },
    { uuid: () => id },
  );
}

function actor(role: OrgRole = "admin") {
  return { orgId: ORG, userId: role === "manager" ? MANAGER : ADMIN, role };
}

function csvWithRows(count: number): string {
  const lines = ["email,name,role"];
  for (let i = 0; i < count; i++) {
    lines.push(`user${i}@example.com,User ${i},member`);
  }
  return lines.join("\n");
}

describe("ImportsService", () => {
  it("admin can upload -> parse -> preview -> confirm; status stays pending; no rows written", async () => {
    const repo = new FakeRepo();
    const store = new FakeStore();
    const service = serviceOf(repo, store);

    const upload = await service.createUploadUrl(actor(), {
      filename: "team.csv",
      contentType: "text/csv",
      byteSize: 64,
      source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
    });
    expect(upload.batchId).toBe(BATCH);
    expect(upload.batch.status).toBe("pending");
    expect(upload.batch.summary.phase).toBe("awaiting_upload");
    expect(upload.fileReference).toBe(`orgs/${ORG}/imports/${BATCH}/team.csv`);

    store.put(
      upload.fileReference,
      "email,name,role\nnew@example.com,New User,member\nalready@example.com,Already,member\n",
    );
    repo.members = [{ email: "already@example.com", disabledAt: null }];

    const parsed = await service.parseBatch(actor(), BATCH);
    expect(parsed.batch.summary.phase).toBe("parsed");
    expect(parsed.headers).toEqual(["email", "name", "role"]);
    expect(parsed.suggestedMapping).toEqual({ email: "email", name: "name", role: "role" });
    expect(parsed.rowCount).toBe(2);

    const preview = await service.previewBatch(actor(), BATCH, {
      email: "email",
      name: "name",
      role: "role",
    });
    expect(preview.counts).toEqual({ valid: 1, skipped: 1, failed: 0 });
    expect(preview.rows.find((r) => r.email === "already@example.com")?.reason).toBe("ALREADY_MEMBER");

    const confirmed = await service.confirmBatch(actor(), BATCH, {
      email: "email",
      name: "name",
      role: "role",
    });
    expect(confirmed.batch.status).toBe("pending" satisfies ImportBatchStatus);
    expect(confirmed.batch.summary.phase).toBe("confirmed");
    expect(confirmed.batch.summary.mapping).toEqual({ email: "email", name: "name", role: "role" });
    expect(confirmed.batch.summary.previewCounts).toEqual({ valid: 1, skipped: 1, failed: 0 });
    expect(confirmed.batch.summary.processingNote).toBe(SLICE1_PROCESSING_NOTE);
    expect(await repo.countBatchRows(ORG, BATCH)).toBe(0);
  });

  it("rejects CSV over 2000 data rows with IMPORT_TOO_MANY_ROWS (never truncates)", async () => {
    const repo = new FakeRepo();
    const store = new FakeStore();
    const service = serviceOf(repo, store);
    const upload = await service.createUploadUrl(actor(), {
      filename: "big.csv",
      contentType: "text/csv",
      byteSize: 100_000,
      source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
    });
    const overCap = MAX_IMPORT_DATA_ROWS + 500;
    store.put(upload.fileReference, csvWithRows(overCap));

    await expect(service.parseBatch(actor(), BATCH)).rejects.toMatchObject({
      code: ErrorCode.IMPORT_TOO_MANY_ROWS,
      statusCode: 400,
    });

    const batch = await repo.findBatch(ORG, BATCH);
    expect(batch?.summary.phase).toBe("awaiting_upload");
    expect(batch?.summary.headers).toBeUndefined();
  });

  it("preview skips pending invites and duplicates; fails invalid email/role", async () => {
    const repo = new FakeRepo();
    const store = new FakeStore();
    const service = serviceOf(repo, store);
    const upload = await service.createUploadUrl(actor(), {
      filename: "team.csv",
      contentType: "text/csv",
      byteSize: 200,
      source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
    });
    store.put(
      upload.fileReference,
      [
        "email,role",
        "ok@example.com,member",
        "not-an-email,member",
        "pending@example.com,member",
        "ok@example.com,client",
        "boss@example.com,superuser",
        ",member",
      ].join("\n"),
    );
    repo.pendingInviteEmails = ["Pending@example.com"];

    await service.parseBatch(actor(), BATCH);
    const preview = await service.previewBatch(actor(), BATCH, { email: "email", role: "role" });
    expect(preview.rows.find((r) => r.email === "ok@example.com" && r.status === "valid")).toBeTruthy();
    expect(preview.rows.find((r) => r.reason === "EMAIL_INVALID")?.status).toBe("failed");
    expect(preview.rows.find((r) => r.email === "pending@example.com")?.reason).toBe(
      "INVITE_ALREADY_PENDING",
    );
    expect(preview.rows.filter((r) => r.reason === "DUPLICATE_IN_FILE")).toHaveLength(1);
    expect(preview.rows.find((r) => r.email === "boss@example.com")?.reason).toBe("ROLE_INVALID");
    expect(preview.rows.find((r) => r.reason === "EMAIL_REQUIRED")?.status).toBe("failed");
  });

  it("manager cannot map role=admin -> ROLE_NOT_ALLOWED", async () => {
    const repo = new FakeRepo();
    const store = new FakeStore();
    const service = serviceOf(repo, store);
    const upload = await service.createUploadUrl(actor("manager"), {
      filename: "team.csv",
      contentType: "text/csv",
      byteSize: 80,
      source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
    });
    store.put(upload.fileReference, "email,role\nnew@example.com,admin\n");
    await service.parseBatch(actor("manager"), BATCH);
    const preview = await service.previewBatch(actor("manager"), BATCH, {
      email: "email",
      role: "role",
    });
    expect(preview.rows[0]).toMatchObject({
      status: "failed",
      reason: "ROLE_NOT_ALLOWED",
      role: "admin",
    });
  });

  it("confirm without parse -> IMPORT_INVALID_PHASE", async () => {
    const repo = new FakeRepo();
    const store = new FakeStore();
    const service = serviceOf(repo, store);
    await service.createUploadUrl(actor(), {
      filename: "team.csv",
      contentType: "text/csv",
      byteSize: 40,
      source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
    });
    await expect(
      service.confirmBatch(actor(), BATCH, { email: "email" }),
    ).rejects.toMatchObject({ code: ErrorCode.IMPORT_INVALID_PHASE });
  });

  it("parse with missing object -> IMPORT_FILE_MISSING", async () => {
    const repo = new FakeRepo();
    const store = new FakeStore();
    const service = serviceOf(repo, store);
    await service.createUploadUrl(actor(), {
      filename: "team.csv",
      contentType: "text/csv",
      byteSize: 40,
      source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
    });
    await expect(service.parseBatch(actor(), BATCH)).rejects.toMatchObject({
      code: ErrorCode.IMPORT_FILE_MISSING,
    });
  });

  it("member role is forbidden at service layer", async () => {
    const repo = new FakeRepo();
    const store = new FakeStore();
    const service = serviceOf(repo, store);
    await expect(
      service.createUploadUrl(actor("member" as OrgRole), {
        filename: "team.csv",
        contentType: "text/csv",
        byteSize: 40,
        source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN });
  });

  it("cross-org findBatch miss -> IMPORT_NOT_FOUND", async () => {
    const repo = new FakeRepo();
    const store = new FakeStore();
    const service = serviceOf(repo, store);
    await service.createUploadUrl(actor(), {
      filename: "team.csv",
      contentType: "text/csv",
      byteSize: 40,
      source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
    });
    await expect(
      service.getBatch({ orgId: "00000000-0000-4000-8000-000000000099", userId: ADMIN, role: "admin" }, BATCH),
    ).rejects.toMatchObject({ code: ErrorCode.IMPORT_NOT_FOUND });
  });
});
