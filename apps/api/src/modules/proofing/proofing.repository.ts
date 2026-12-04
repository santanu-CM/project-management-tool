import type {
  OrgRole,
  PrismaClient,
  ProofAnnotationKind,
  ProofApprovalStatus,
  TaskAttachmentKind,
} from "@prisma/client";
import { AppError, ErrorCode } from "../../errors.js";
import { writeAuditLog, type AuditWriteInput } from "../../lib/audit.js";

export type ProjectRef = { id: string; orgId: string };
export type MemberRef = { userId: string; role: OrgRole };
export type TaskRef = { id: string; orgId: string; projectId: string };

export type ProofAttachmentRecord = {
  id: string;
  orgId: string;
  projectId: string;
  taskId: string;
  commentId: string | null;
  kind: TaskAttachmentKind;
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

export type AnnotationRecord = {
  id: string;
  orgId: string;
  projectId: string;
  taskId: string;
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
  /** `null` reopens; an object resolves. Omitted leaves resolve state alone. */
  resolved?: { at: Date; byUserId: string } | null;
};

export type ProofingRepository = {
  findProject(orgId: string, projectId: string): Promise<ProjectRef | null>;
  findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null>;
  findTask(orgId: string, projectId: string, taskId: string): Promise<TaskRef | null>;
  findAttachment(orgId: string, taskId: string, attachmentId: string): Promise<ProofAttachmentRecord | null>;
  listVersionFamily(orgId: string, taskId: string, rootId: string): Promise<ProofAttachmentRecord[]>;
  createVersionRow(input: {
    id: string;
    orgId: string;
    projectId: string;
    taskId: string;
    proofRootId: string;
    uploadedByUserId: string;
    r2Key: string;
    originalFilename: string;
    contentType: string;
    byteSize: number;
    audit: AuditWriteInput;
  }): Promise<ProofAttachmentRecord>;
  setApprovalDecision(input: {
    orgId: string;
    attachmentId: string;
    status: "approved" | "rejected";
    decidedByUserId: string;
    decidedAt: Date;
    audit: AuditWriteInput;
  }): Promise<ProofAttachmentRecord | null>;
  countAnnotations(orgId: string, attachmentId: string): Promise<number>;
  listAnnotations(
    orgId: string,
    attachmentId: string,
    page: { afterNumber: number; limit: number },
  ): Promise<AnnotationRecord[]>;
  findAnnotation(orgId: string, attachmentId: string, annotationId: string): Promise<AnnotationRecord | null>;
  /** Issues the next number from the attachment's counter (never reused). */
  createAnnotation(input: {
    orgId: string;
    projectId: string;
    taskId: string;
    attachmentId: string;
    authorId: string;
    body: string;
    geometry: AnnotationGeometry;
    audit: AuditWriteInput;
  }): Promise<AnnotationRecord>;
  updateAnnotation(input: {
    orgId: string;
    attachmentId: string;
    annotationId: string;
    patch: AnnotationPatch;
    audits: AuditWriteInput[];
  }): Promise<AnnotationRecord | null>;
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
  taskId: true,
  commentId: true,
  kind: true,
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
  taskId: true,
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

export function createPrismaProofingRepository(prisma: PrismaClient): ProofingRepository {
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

    async findTask(orgId, projectId, taskId) {
      return prisma.task.findFirst({
        where: { id: taskId, orgId, projectId, deletedAt: null },
        select: { id: true, orgId: true, projectId: true },
      });
    },

    async findAttachment(orgId, taskId, attachmentId) {
      return prisma.taskAttachment.findFirst({
        where: { id: attachmentId, orgId, taskId },
        select: attachmentSelect,
      });
    },

    async listVersionFamily(orgId, taskId, rootId) {
      return prisma.taskAttachment.findMany({
        where: {
          orgId,
          taskId,
          OR: [{ id: rootId }, { proofRootId: rootId }],
        },
        orderBy: { version: "asc" },
        select: attachmentSelect,
      });
    },

    async createVersionRow(input) {
      return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT "id" FROM "task_attachments"
          WHERE "id" = ${input.proofRootId}::uuid AND "org_id" = ${input.orgId}::uuid
          FOR UPDATE`;
        const max = await tx.taskAttachment.aggregate({
          where: {
            orgId: input.orgId,
            OR: [{ id: input.proofRootId }, { proofRootId: input.proofRootId }],
          },
          _max: { version: true },
        });
        const version = (max._max.version ?? 0) + 1;
        const row = await tx.taskAttachment.create({
          data: {
            id: input.id,
            orgId: input.orgId,
            projectId: input.projectId,
            taskId: input.taskId,
            proofRootId: input.proofRootId,
            // A proof version always belongs to the Files section.
            kind: "file",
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
        const result = await tx.taskAttachment.updateMany({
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
        return tx.taskAttachment.findFirst({
          where: { id: input.attachmentId, orgId: input.orgId },
          select: attachmentSelect,
        });
      });
    },

    async countAnnotations(orgId, attachmentId) {
      return prisma.proofAnnotation.count({ where: { orgId, attachmentId } });
    },

    async listAnnotations(orgId, attachmentId, page) {
      return prisma.proofAnnotation.findMany({
        where: { orgId, attachmentId, number: { gt: page.afterNumber } },
        orderBy: { number: "asc" },
        take: page.limit,
        select: annotationSelect,
      });
    },

    async findAnnotation(orgId, attachmentId, annotationId) {
      return prisma.proofAnnotation.findFirst({
        where: { id: annotationId, orgId, attachmentId },
        select: annotationSelect,
      });
    },

    async createAnnotation(input) {
      return prisma.$transaction(async (tx) => {
        // Row-locks the attachment, so concurrent creates serialize on the counter.
        const issued = await tx.$queryRaw<{ annotation_seq: number }[]>`
          UPDATE "task_attachments" SET "annotation_seq" = "annotation_seq" + 1
          WHERE "id" = ${input.attachmentId}::uuid AND "org_id" = ${input.orgId}::uuid
          RETURNING "annotation_seq"`;
        const number = issued[0]?.annotation_seq;
        if (number === undefined) {
          throw new AppError(ErrorCode.ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
        }
        const row = await tx.proofAnnotation.create({
          data: {
            orgId: input.orgId,
            projectId: input.projectId,
            taskId: input.taskId,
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
        const result = await tx.proofAnnotation.updateMany({
          where: { id: input.annotationId, orgId: input.orgId, attachmentId: input.attachmentId },
          data,
        });
        if (result.count === 0) {
          return null;
        }
        for (const audit of input.audits) {
          await writeAuditLog(tx, audit);
        }
        return tx.proofAnnotation.findFirst({
          where: { id: input.annotationId, orgId: input.orgId },
          select: annotationSelect,
        });
      });
    },

    async deleteAnnotation(input) {
      return prisma.$transaction(async (tx) => {
        const result = await tx.proofAnnotation.deleteMany({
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
