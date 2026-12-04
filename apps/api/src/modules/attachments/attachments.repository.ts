import type { OrgRole, PrismaClient, ProofApprovalStatus, TaskAttachmentKind } from "@prisma/client";
import { writeAuditLog, type AuditWriteInput } from "../../lib/audit.js";

export type ProjectRef = {
  id: string;
  orgId: string;
};

export type MemberRef = {
  userId: string;
  role: OrgRole;
};

export type TaskRef = {
  id: string;
  orgId: string;
  projectId: string;
};

export type AttachmentRecord = {
  id: string;
  orgId: string;
  projectId: string;
  taskId: string;
  uploadedByUserId: string;
  commentId: string | null;
  /** file = Task Files section (proofable); comment = comment upload/draft. */
  kind: TaskAttachmentKind;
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

export type AttachmentsRepository = {
  findProject(orgId: string, projectId: string): Promise<ProjectRef | null>;
  findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null>;
  findTask(orgId: string, projectId: string, taskId: string): Promise<TaskRef | null>;
  listAttachments(orgId: string, taskId: string): Promise<AttachmentRecord[]>;
  findAttachment(orgId: string, taskId: string, attachmentId: string): Promise<AttachmentRecord | null>;
  findCommentAuthor(orgId: string, taskId: string, commentId: string): Promise<string | null>;
  createAttachment(input: {
    id: string;
    orgId: string;
    projectId: string;
    taskId: string;
    uploadedByUserId: string;
    /** Required: decides Files-section visibility and proofing. */
    kind: TaskAttachmentKind;
    r2Key: string;
    originalFilename: string;
    contentType: string;
    byteSize: number;
    audit?: AuditWriteInput;
  }): Promise<AttachmentRecord>;
  deleteAttachment(
    orgId: string,
    taskId: string,
    attachmentId: string,
    audit?: AuditWriteInput,
  ): Promise<boolean>;
  /** Deletes every row in the proof version family; returns storage keys removed from DB. */
  deleteAttachmentFamily(
    orgId: string,
    taskId: string,
    attachmentId: string,
    audit?: AuditWriteInput,
  ): Promise<{ r2Keys: string[] } | null>;
  writeAuditLog(input: AuditWriteInput): Promise<void>;
};

const attachmentSelect = {
  id: true,
  orgId: true,
  projectId: true,
  taskId: true,
  uploadedByUserId: true,
  commentId: true,
  kind: true,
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

export function createPrismaAttachmentsRepository(prisma: PrismaClient): AttachmentsRepository {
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

    async listAttachments(orgId, taskId) {
      // Files section: rows uploaded as task Files only. Comment uploads -
      // linked, still a draft, or orphaned by a deleted comment - never appear.
      const rows = await prisma.taskAttachment.findMany({
        where: { orgId, taskId, kind: "file" },
        orderBy: [{ createdAt: "asc" }],
        select: attachmentSelect,
      });
      const latestByRoot = new Map<string, AttachmentRecord>();
      for (const row of rows) {
        const root = row.proofRootId ?? row.id;
        const current = latestByRoot.get(root);
        if (!current || row.version > current.version) {
          latestByRoot.set(root, row);
        }
      }
      return Array.from(latestByRoot.values()).sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
      );
    },

    async findAttachment(orgId, taskId, attachmentId) {
      return prisma.taskAttachment.findFirst({
        where: { id: attachmentId, orgId, taskId },
        select: attachmentSelect,
      });
    },

    async findCommentAuthor(orgId, taskId, commentId) {
      const row = await prisma.taskComment.findFirst({
        where: { id: commentId, orgId, taskId },
        select: { authorId: true },
      });
      return row?.authorId ?? null;
    },

    async createAttachment(input) {
      return prisma.$transaction(async (tx) => {
        const row = await tx.taskAttachment.create({
          data: {
            id: input.id,
            orgId: input.orgId,
            projectId: input.projectId,
            taskId: input.taskId,
            uploadedByUserId: input.uploadedByUserId,
            kind: input.kind,
            r2Key: input.r2Key,
            originalFilename: input.originalFilename,
            contentType: input.contentType,
            byteSize: input.byteSize,
            version: 1,
            approvalStatus: "pending",
          },
          select: attachmentSelect,
        });
        if (input.audit) {
          await writeAuditLog(tx, input.audit);
        }
        return row;
      });
    },

    async deleteAttachment(orgId, taskId, attachmentId, audit) {
      const existing = await prisma.taskAttachment.findFirst({
        where: { id: attachmentId, orgId, taskId },
        select: { id: true },
      });
      if (!existing) {
        return false;
      }
      await prisma.$transaction(async (tx) => {
        await tx.taskAttachment.delete({ where: { id: attachmentId } });
        if (audit) {
          await writeAuditLog(tx, audit);
        }
      });
      return true;
    },

    async deleteAttachmentFamily(orgId, taskId, attachmentId, audit) {
      const row = await prisma.taskAttachment.findFirst({
        where: { id: attachmentId, orgId, taskId },
        select: attachmentSelect,
      });
      if (!row) {
        return null;
      }
      const rootId = row.proofRootId ?? row.id;
      const members = await prisma.taskAttachment.findMany({
        where: {
          orgId,
          taskId,
          OR: [{ id: rootId }, { proofRootId: rootId }],
        },
        select: { id: true, r2Key: true },
      });
      await prisma.$transaction(async (tx) => {
        await tx.taskAttachment.deleteMany({
          where: { id: { in: members.map((m) => m.id) } },
        });
        if (audit) {
          await writeAuditLog(tx, audit);
        }
      });
      return { r2Keys: members.map((m) => m.r2Key) };
    },

    async writeAuditLog(input) {
      await writeAuditLog(prisma, input);
    },
  };
}
