import type { ImportBatchStatus, Prisma, PrismaClient } from "@prisma/client";
import type { ImportBatchSummary } from "./imports.constants.js";

export type ImportBatchRecord = {
  id: string;
  orgId: string;
  projectId: string | null;
  uploadedByUserId: string;
  source: string;
  status: ImportBatchStatus;
  fileReference: string;
  summary: ImportBatchSummary;
  createdAt: Date;
  updatedAt: Date;
};

export type OrgMemberEmailRef = {
  email: string;
  disabledAt: Date | null;
};

export type ImportsRepository = {
  createBatch: (input: {
    id: string;
    orgId: string;
    uploadedByUserId: string;
    source: string;
    fileReference: string;
    summary: ImportBatchSummary;
  }) => Promise<ImportBatchRecord>;
  findBatch: (orgId: string, batchId: string) => Promise<ImportBatchRecord | null>;
  updateBatch: (
    orgId: string,
    batchId: string,
    data: { summary: ImportBatchSummary },
  ) => Promise<ImportBatchRecord>;
  listMemberEmails: (orgId: string) => Promise<OrgMemberEmailRef[]>;
  listPendingInviteEmails: (orgId: string) => Promise<string[]>;
  countBatchRows: (orgId: string, batchId: string) => Promise<number>;
};

function asSummary(value: Prisma.JsonValue): ImportBatchSummary {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as ImportBatchSummary;
  }
  return { phase: "awaiting_upload" };
}

function toRecord(row: {
  id: string;
  orgId: string;
  projectId: string | null;
  uploadedByUserId: string;
  source: string;
  status: ImportBatchStatus;
  fileReference: string;
  summary: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
}): ImportBatchRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    uploadedByUserId: row.uploadedByUserId,
    source: row.source,
    status: row.status,
    fileReference: row.fileReference,
    summary: asSummary(row.summary),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createPrismaImportsRepository(prisma: PrismaClient): ImportsRepository {
  return {
    async createBatch(input) {
      const row = await prisma.importBatch.create({
        data: {
          id: input.id,
          orgId: input.orgId,
          projectId: null,
          uploadedByUserId: input.uploadedByUserId,
          source: input.source,
          status: "pending",
          fileReference: input.fileReference,
          summary: input.summary as Prisma.InputJsonValue,
        },
      });
      return toRecord(row);
    },

    async findBatch(orgId, batchId) {
      const row = await prisma.importBatch.findFirst({
        where: { id: batchId, orgId },
      });
      return row ? toRecord(row) : null;
    },

    async updateBatch(orgId, batchId, data) {
      const row = await prisma.importBatch.update({
        where: { id_orgId: { id: batchId, orgId } },
        data: { summary: data.summary as Prisma.InputJsonValue },
      });
      return toRecord(row);
    },

    async listMemberEmails(orgId) {
      const rows = await prisma.orgMember.findMany({
        where: { orgId },
        select: {
          disabledAt: true,
          user: { select: { email: true } },
        },
      });
      return rows.map((row) => ({
        email: row.user.email,
        disabledAt: row.disabledAt,
      }));
    },

    async listPendingInviteEmails(orgId) {
      const rows = await prisma.invite.findMany({
        where: { orgId, status: "pending" },
        select: { email: true },
      });
      return rows.map((row) => row.email);
    },

    async countBatchRows(orgId, batchId) {
      return prisma.importBatchRow.count({
        where: { orgId, batchId },
      });
    },
  };
}
