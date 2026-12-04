import type { OrgRole, PrismaClient, ProofAnnotationKind, ProofApprovalStatus } from "@prisma/client";
import { AppError, ErrorCode } from "../../errors.js";
import { writeAuditLog, type AuditWriteInput } from "../../lib/audit.js";

export type ProjectRef = { id: string; orgId: string };
export type MemberRef = { userId: string; role: OrgRole };
export type DiscussionRef = {
  id: string;
  orgId: string;
  projectId: string;
  visibility: "public" | "private";
  archivedAt: Date | null;
  deletedAt: Date | null;
};

export type DiscussionProofAttachmentRecord = {
  id: string;
  orgId: string;
  projectId: string;
  discussionId: string;
  messageId: string | null;
  uploadedByUserId: string;
  r2Key: string;
  originalFilename: string;
  contentType: string;
  byteSize: number;
  version: number;
  approvalStatus: ProofApprovalStatus;
  proofRootId: string | null;
  approvalDecidedByUserId: string | null;
  approvalDecidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type UserRef = { id: string; name: string };

export type DiscussionAnnotationRecord = {
  id: string;
  orgId: string;
  projectId: string;
  discussionId: string;
  attachmentId: string;
  number: number;
  kind: ProofAnnotationKind;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  body: string;
  author: UserRef;
  resolvedAt: Date | null;
  resolvedBy: UserRef | null;
  createdAt: Date;
  updatedAt: Date;
};

export type AnnotationGeometry = {
  kind: ProofAnnotationKind;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type AnnotationPatch = {
  body?: string;
  resolved?: { at: Date; byUserId: string } | null;
};

export type DiscussionProofingRepository = {
  findProject(orgId: string, projectId: string): Promise<ProjectRef | null>;
  findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null>;
  findDiscussion(orgId: string, projectId: string, discussionId: string): Promise<DiscussionRef | null>;
  isParticipant(orgId: string, discussionId: string, userId: string): Promise<boolean>;
  listEligibleParticipantIds(orgId: string, projectId: string, discussionId: string): Promise<string[]>;
  listActiveAdminManagerIds(orgId: string): Promise<string[]>;
  findAttachment(
    orgId: string,
    discussionId: string,
    attachmentId: string,
  ): Promise<DiscussionProofAttachmentRecord | null>;
  listVersionFamily(orgId: string, discussionId: string, rootId: string): Promise<DiscussionProofAttachmentRecord[]>;
  createVersionRow(input: {
    id: string;
    orgId: string;
    projectId: string;
    discussionId: string;
    messageId: string;
    proofRootId: string;
    uploadedByUserId: string;
    r2Key: string;
    originalFilename: string;
    contentType: string;
    byteSize: number;
    audit: AuditWriteInput;
  }): Promise<DiscussionProofAttachmentRecord>;
  setApprovalDecision(input: {
    orgId: string;
    attachmentId: string;
    status: "approved" | "rejected";
    decidedByUserId: string;
    decidedAt: Date;
    audit: AuditWriteInput;
  }): Promise<DiscussionProofAttachmentRecord | null>;
  countAnnotations(orgId: string, attachmentId: string): Promise<number>;
  listAnnotations(
    orgId: string,
    attachmentId: string,
    page: { afterNumber: number; limit: number },
  ): Promise<DiscussionAnnotationRecord[]>;
  findAnnotation(
    orgId: string,
    attachmentId: string,
    annotationId: string,
  ): Promise<DiscussionAnnotationRecord | null>;
  createAnnotation(input: {
    orgId: string;
    projectId: string;
    discussionId: string;
    attachmentId: string;
    authorId: string;
    body: string;
    geometry: AnnotationGeometry;
    audit: AuditWriteInput;
  }): Promise<DiscussionAnnotationRecord>;
  updateAnnotation(input: {
    orgId: string;
    attachmentId: string;
    annotationId: string;
    patch: AnnotationPatch;
    audits: AuditWriteInput[];
  }): Promise<DiscussionAnnotationRecord | null>;
  deleteAnnotation(input: {
    orgId: string;
    attachmentId: string;
    annotationId: string;
    audit: AuditWriteInput;
  }): Promise<boolean>;
};

const attachmentSelect = {
  id: true,
  orgId: true,
  projectId: true,
  discussionId: true,
  messageId: true,
  uploadedByUserId: true,
  r2Key: true,
  originalFilename: true,
  contentType: true,
  byteSize: true,
  version: true,
  approvalStatus: true,
  proofRootId: true,
  approvalDecidedByUserId: true,
  approvalDecidedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const annotationSelect = {
  id: true,
  orgId: true,
  projectId: true,
  discussionId: true,
  attachmentId: true,
  number: true,
  kind: true,
  page: true,
  x: true,
  y: true,
  width: true,
  height: true,
  body: true,
  resolvedAt: true,
  createdAt: true,
  updatedAt: true,
  author: { select: { id: true, name: true } },
  resolvedBy: { select: { id: true, name: true } },
} as const;

export function createPrismaDiscussionProofingRepository(prisma: PrismaClient): DiscussionProofingRepository {
  return {
    async findProject(orgId, projectId) {
      return prisma.project.findFirst({
        where: { id: projectId, orgId, deletedAt: null },
        select: { id: true, orgId: true },
      });
    },

    async findProjectMember(orgId, projectId, userId) {
      return prisma.projectMember.findFirst({
        where: { orgId, projectId, userId },
        select: { userId: true, role: true },
      });
    },

    async findDiscussion(orgId, projectId, discussionId) {
      return prisma.discussion.findFirst({
        where: { id: discussionId, orgId, projectId },
        select: {
          id: true,
          orgId: true,
          projectId: true,
          visibility: true,
          archivedAt: true,
          deletedAt: true,
        },
      });
    },

    async isParticipant(orgId, discussionId, userId) {
      const row = await prisma.discussionParticipant.findFirst({
        where: { orgId, discussionId, userId },
        select: { id: true },
      });
      return Boolean(row);
    },

    async listEligibleParticipantIds(orgId, projectId, discussionId) {
      void projectId;
      const rows = await prisma.discussionParticipant.findMany({
        where: { orgId, discussionId },
        select: { userId: true },
      });
      return rows.map((r) => r.userId);
    },

    async listActiveAdminManagerIds(orgId) {
      const rows = await prisma.orgMember.findMany({
        where: { orgId, role: { in: ["admin", "manager"] }, disabledAt: null },
        select: { userId: true },
      });
      return rows.map((r) => r.userId);
    },

    async findAttachment(orgId, discussionId, attachmentId) {
      return prisma.discussionMessageAttachment.findFirst({
        where: { id: attachmentId, orgId, discussionId },
        select: attachmentSelect,
      });
    },

    async listVersionFamily(orgId, discussionId, rootId) {
      return prisma.discussionMessageAttachment.findMany({
        where: {
          orgId,
          discussionId,
          OR: [{ id: rootId }, { proofRootId: rootId }],
        },
        orderBy: { version: "asc" },
        select: attachmentSelect,
      });
    },

    async createVersionRow(input) {
      return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT "id" FROM "discussion_message_attachments"
          WHERE "id" = ${input.proofRootId}::uuid AND "org_id" = ${input.orgId}::uuid
          FOR UPDATE`;
        const max = await tx.discussionMessageAttachment.aggregate({
          where: {
            orgId: input.orgId,
            discussionId: input.discussionId,
            OR: [{ id: input.proofRootId }, { proofRootId: input.proofRootId }],
          },
          _max: { version: true },
        });
        const version = (max._max.version ?? 0) + 1;
        const row = await tx.discussionMessageAttachment.create({
          data: {
            id: input.id,
            orgId: input.orgId,
            projectId: input.projectId,
            discussionId: input.discussionId,
            messageId: input.messageId,
            proofRootId: input.proofRootId,
            version,
            uploadedByUserId: input.uploadedByUserId,
            r2Key: input.r2Key,
            originalFilename: input.originalFilename,
            contentType: input.contentType,
            byteSize: input.byteSize,
            approvalStatus: "pending",
          },
          select: attachmentSelect,
        });
        await writeAuditLog(tx, input.audit);
        return row;
      });
    },

    async setApprovalDecision(input) {
      return prisma.$transaction(async (tx) => {
        const result = await tx.discussionMessageAttachment.updateMany({
          where: {
            id: input.attachmentId,
            orgId: input.orgId,
            approvalStatus: "pending",
          },
          data: {
            approvalStatus: input.status,
            approvalDecidedByUserId: input.decidedByUserId,
            approvalDecidedAt: input.decidedAt,
          },
        });
        if (result.count === 0) {
          return null;
        }
        await writeAuditLog(tx, input.audit);
        return tx.discussionMessageAttachment.findFirst({
          where: { id: input.attachmentId, orgId: input.orgId },
          select: attachmentSelect,
        });
      });
    },

    async countAnnotations(orgId, attachmentId) {
      return prisma.discussionProofAnnotation.count({ where: { orgId, attachmentId } });
    },

    async listAnnotations(orgId, attachmentId, page) {
      return prisma.discussionProofAnnotation.findMany({
        where: { orgId, attachmentId, number: { gt: page.afterNumber } },
        orderBy: { number: "asc" },
        take: page.limit,
        select: annotationSelect,
      });
    },

    async findAnnotation(orgId, attachmentId, annotationId) {
      return prisma.discussionProofAnnotation.findFirst({
        where: { id: annotationId, orgId, attachmentId },
        select: annotationSelect,
      });
    },

    async createAnnotation(input) {
      return prisma.$transaction(async (tx) => {
        const issued = await tx.$queryRaw<{ annotation_seq: number }[]>`
          UPDATE "discussion_message_attachments" SET "annotation_seq" = "annotation_seq" + 1
          WHERE "id" = ${input.attachmentId}::uuid AND "org_id" = ${input.orgId}::uuid
          RETURNING "annotation_seq"`;
        const number = issued[0]?.annotation_seq;
        if (number === undefined) {
          throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
        }
        const row = await tx.discussionProofAnnotation.create({
          data: {
            orgId: input.orgId,
            projectId: input.projectId,
            discussionId: input.discussionId,
            attachmentId: input.attachmentId,
            authorId: input.authorId,
            number,
            body: input.body,
            ...input.geometry,
          },
          select: annotationSelect,
        });
        await writeAuditLog(tx, {
          ...input.audit,
          resourceId: row.id,
          metadata: { ...(input.audit.metadata ?? {}), annotationId: row.id, number: row.number },
        });
        return row;
      });
    },

    async updateAnnotation(input) {
      return prisma.$transaction(async (tx) => {
        const data: { body?: string; resolvedAt?: Date | null; resolvedByUserId?: string | null } = {};
        if (input.patch.body !== undefined) {
          data.body = input.patch.body;
        }
        if (input.patch.resolved !== undefined) {
          data.resolvedAt = input.patch.resolved?.at ?? null;
          data.resolvedByUserId = input.patch.resolved?.byUserId ?? null;
        }
        const result = await tx.discussionProofAnnotation.updateMany({
          where: { id: input.annotationId, orgId: input.orgId, attachmentId: input.attachmentId },
          data,
        });
        if (result.count === 0) {
          return null;
        }
        for (const audit of input.audits) {
          await writeAuditLog(tx, audit);
        }
        return tx.discussionProofAnnotation.findFirst({
          where: { id: input.annotationId, orgId: input.orgId },
          select: annotationSelect,
        });
      });
    },

    async deleteAnnotation(input) {
      return prisma.$transaction(async (tx) => {
        const result = await tx.discussionProofAnnotation.deleteMany({
          where: { id: input.annotationId, orgId: input.orgId, attachmentId: input.attachmentId },
        });
        if (result.count === 0) {
          return false;
        }
        await writeAuditLog(tx, input.audit);
        return true;
      });
    },
  };
}
