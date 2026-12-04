import type { OrgRole, PrismaClient, ProofApprovalStatus } from "@prisma/client";
import { writeAuditLog, type AuditWriteInput } from "../../lib/audit.js";

export class CommentAttachmentLinkError extends Error {
  constructor() {
    super("COMMENT_ATTACHMENT_INVALID");
    this.name = "CommentAttachmentLinkError";
  }
}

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

export type CommentAttachmentRecord = {
  id: string;
  orgId: string;
  projectId: string;
  taskId: string;
  commentId: string | null;
  uploadedByUserId: string;
  originalFilename: string;
  contentType: string;
  byteSize: number;
  version: number;
  approvalStatus: ProofApprovalStatus;
  createdAt: Date;
  updatedAt: Date;
};

export type CommentRecord = {
  id: string;
  orgId: string;
  taskId: string;
  authorId: string;
  body: string;
  createdAt: Date;
  updatedAt: Date;
  attachments: CommentAttachmentRecord[];
};

export type CommentsRepository = {
  findProject(orgId: string, projectId: string): Promise<ProjectRef | null>;
  findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null>;
  findTask(orgId: string, projectId: string, taskId: string): Promise<TaskRef | null>;
  listComments(orgId: string, taskId: string): Promise<CommentRecord[]>;
  findComment(orgId: string, taskId: string, commentId: string): Promise<CommentRecord | null>;
  createComment(input: {
    orgId: string;
    taskId: string;
    authorId: string;
    body: string;
    attachmentIds?: string[];
    audit?: AuditWriteInput;
  }): Promise<CommentRecord>;
  updateComment(input: {
    orgId: string;
    taskId: string;
    commentId: string;
    body: string;
    attachmentIds?: string[];
    authorId: string;
    audit?: AuditWriteInput;
  }): Promise<CommentRecord | null>;
  deleteComment(orgId: string, taskId: string, commentId: string, audit?: AuditWriteInput): Promise<boolean>;
  writeAuditLog(input: AuditWriteInput): Promise<void>;
};

const commentAttachmentSelect = {
  id: true,
  orgId: true,
  projectId: true,
  taskId: true,
  commentId: true,
  uploadedByUserId: true,
  originalFilename: true,
  contentType: true,
  byteSize: true,
  version: true,
  approvalStatus: true,
  createdAt: true,
  updatedAt: true,
} as const;

const commentSelect = {
  id: true,
  orgId: true,
  taskId: true,
  authorId: true,
  body: true,
  createdAt: true,
  updatedAt: true,
  attachments: {
    orderBy: { createdAt: "asc" as const },
    select: commentAttachmentSelect,
  },
} as const;

export function createPrismaCommentsRepository(prisma: PrismaClient): CommentsRepository {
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

    async listComments(orgId, taskId) {
      return prisma.taskComment.findMany({
        where: { orgId, taskId },
        orderBy: { createdAt: "asc" },
        select: commentSelect,
      });
    },

    async findComment(orgId, taskId, commentId) {
      return prisma.taskComment.findFirst({
        where: { id: commentId, orgId, taskId },
        select: commentSelect,
      });
    },

    async createComment(input) {
      const attachmentIds = [...new Set(input.attachmentIds ?? [])];
      return prisma.$transaction(async (tx) => {
        const comment = await tx.taskComment.create({
          data: {
            orgId: input.orgId,
            taskId: input.taskId,
            authorId: input.authorId,
            body: input.body,
          },
          select: { id: true },
        });
        if (attachmentIds.length > 0) {
          const result = await tx.taskAttachment.updateMany({
            where: {
              id: { in: attachmentIds },
              orgId: input.orgId,
              taskId: input.taskId,
              uploadedByUserId: input.authorId,
              commentId: null,
              // A Files-section row can never be pulled onto a comment.
              kind: "comment",
            },
            data: { commentId: comment.id },
          });
          if (result.count !== attachmentIds.length) {
            throw new CommentAttachmentLinkError();
          }
        }
        if (input.audit) {
          await writeAuditLog(tx, {
            ...input.audit,
            resourceId: comment.id,
            taskId: input.taskId,
            orgId: input.orgId,
            metadata: { ...(input.audit.metadata ?? {}), commentId: comment.id },
          });
        }
        return tx.taskComment.findUniqueOrThrow({
          where: { id: comment.id },
          select: commentSelect,
        });
      });
    },

    async updateComment(input) {
      const existing = await prisma.taskComment.findFirst({
        where: { id: input.commentId, orgId: input.orgId, taskId: input.taskId },
        select: { id: true },
      });
      if (!existing) {
        return null;
      }
      const attachmentIds = [...new Set(input.attachmentIds ?? [])];
      return prisma.$transaction(async (tx) => {
        await tx.taskComment.update({
          where: { id: input.commentId },
          data: { body: input.body },
        });
        if (attachmentIds.length > 0) {
          const result = await tx.taskAttachment.updateMany({
            where: {
              id: { in: attachmentIds },
              orgId: input.orgId,
              taskId: input.taskId,
              uploadedByUserId: input.authorId,
              commentId: null,
              kind: "comment",
            },
            data: { commentId: input.commentId },
          });
          if (result.count !== attachmentIds.length) {
            throw new CommentAttachmentLinkError();
          }
        }
        if (input.audit) {
          await writeAuditLog(tx, input.audit);
        }
        return tx.taskComment.findUniqueOrThrow({
          where: { id: input.commentId },
          select: commentSelect,
        });
      });
    },

    async deleteComment(orgId, taskId, commentId, audit) {
      const existing = await prisma.taskComment.findFirst({
        where: { id: commentId, orgId, taskId },
        select: { id: true },
      });
      if (!existing) {
        return false;
      }
      await prisma.$transaction(async (tx) => {
        await tx.taskComment.delete({ where: { id: commentId } });
        if (audit) {
          await writeAuditLog(tx, audit);
        }
      });
      return true;
    },

    async writeAuditLog(input) {
      await writeAuditLog(prisma, input);
    },
  };
}
