import type { OrgRole } from "@prisma/client";
import type { Clock } from "../../lib/crypto.js";
import { AppError, ErrorCode } from "../../errors.js";
import { AuditAction } from "../../lib/audit.js";
import type { CommentEventPublisher } from "./comments.events.js";
import {
  CommentAttachmentLinkError,
  type CommentAttachmentRecord,
  type CommentRecord,
  type CommentsRepository,
} from "./comments.repository.js";

export type Actor = {
  orgId: string;
  projectId: string;
  userId: string;
  role: OrgRole;
};

function canSeeAllProjects(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canWriteComments(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member" || role === "client";
}

function canModerateComments(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function toPublicAttachment(row: CommentAttachmentRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    taskId: row.taskId,
    commentId: row.commentId,
    uploadedByUserId: row.uploadedByUserId,
    originalFilename: row.originalFilename,
    contentType: row.contentType,
    byteSize: row.byteSize,
    version: row.version,
    approvalStatus: row.approvalStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPublicComment(row: CommentRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    taskId: row.taskId,
    authorId: row.authorId,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    attachments: row.attachments.map(toPublicAttachment),
  };
}

export class CommentsService {
  constructor(
    private readonly repo: CommentsRepository,
    private readonly events: CommentEventPublisher,
    private readonly clock: Clock,
  ) {}

  async listComments(actor: Actor, taskId: string) {
    await this.requireVisibleTask(actor, taskId);
    const rows = await this.repo.listComments(actor.orgId, taskId);
    return rows.map(toPublicComment);
  }

  async createComment(
    actor: Actor,
    taskId: string,
    input: { body: string; attachmentIds?: string[]; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleTask(actor, taskId);
    this.requireCommentWrite(actor.role);
    let row: CommentRecord;
    try {
      row = await this.repo.createComment({
        orgId: actor.orgId,
        taskId,
        authorId: actor.userId,
        body: input.body,
        attachmentIds: input.attachmentIds,
        audit: {
          orgId: actor.orgId,
          actorUserId: actor.userId,
          action: AuditAction.COMMENT_CREATED,
          resourceType: "comment",
          resourceId: null,
          taskId,
          metadata: {
            ...(input.attachmentIds && input.attachmentIds.length > 0
              ? { attachmentCount: new Set(input.attachmentIds).size }
              : {}),
          },
        },
      });
    } catch (error) {
      if (error instanceof CommentAttachmentLinkError) {
        throw new AppError(ErrorCode.COMMENT_ATTACHMENT_INVALID, "Comment attachments are invalid", 400);
      }
      throw error;
    }
    await this.events.commentAdded({
      orgId: actor.orgId,
      projectId: actor.projectId,
      taskId,
      commentId: row.id,
      authorUserId: actor.userId,
      occurredAt: this.clock.now(),
    });
    return toPublicComment(row);
  }

  async patchComment(
    actor: Actor,
    taskId: string,
    commentId: string,
    input: { body: string; attachmentIds?: string[]; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleTask(actor, taskId);
    const existing = await this.repo.findComment(actor.orgId, taskId, commentId);
    if (!existing) {
      throw new AppError(ErrorCode.COMMENT_NOT_FOUND, "Comment not found", 404);
    }
    this.requireCommentMutate(actor, existing.authorId);
    let updated: CommentRecord | null;
    try {
      updated = await this.repo.updateComment({
        orgId: actor.orgId,
        taskId,
        commentId,
        body: input.body,
        attachmentIds: input.attachmentIds,
        // Link check is uploader ownership (actor), same as createComment.
        authorId: actor.userId,
        audit: {
          orgId: actor.orgId,
          actorUserId: actor.userId,
          action: AuditAction.COMMENT_UPDATED,
          resourceType: "comment",
          resourceId: commentId,
          taskId,
          metadata: {
            commentId,
            ...(input.attachmentIds && input.attachmentIds.length > 0
              ? { attachmentCount: new Set(input.attachmentIds).size }
              : {}),
          },
        },
      });
    } catch (error) {
      if (error instanceof CommentAttachmentLinkError) {
        throw new AppError(ErrorCode.COMMENT_ATTACHMENT_INVALID, "Comment attachments are invalid", 400);
      }
      throw error;
    }
    if (!updated) {
      throw new AppError(ErrorCode.COMMENT_NOT_FOUND, "Comment not found", 404);
    }
    return toPublicComment(updated);
  }

  async deleteComment(actor: Actor, taskId: string, commentId: string) {
    await this.requireVisibleTask(actor, taskId);
    const existing = await this.repo.findComment(actor.orgId, taskId, commentId);
    if (!existing) {
      throw new AppError(ErrorCode.COMMENT_NOT_FOUND, "Comment not found", 404);
    }
    this.requireCommentMutate(actor, existing.authorId);
    const deleted = await this.repo.deleteComment(actor.orgId, taskId, commentId, {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      action: AuditAction.COMMENT_DELETED,
      resourceType: "comment",
      resourceId: commentId,
      taskId,
      metadata: { commentId },
    });
    if (!deleted) {
      throw new AppError(ErrorCode.COMMENT_NOT_FOUND, "Comment not found", 404);
    }
    return { id: commentId };
  }

  private async requireVisibleTask(actor: Actor, taskId: string) {
    const project = await this.repo.findProject(actor.orgId, actor.projectId);
    if (!project) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    if (!canSeeAllProjects(actor.role)) {
      const membership = await this.repo.findProjectMember(actor.orgId, actor.projectId, actor.userId);
      if (!membership) {
        throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
      }
    }
    const task = await this.repo.findTask(actor.orgId, actor.projectId, taskId);
    if (!task) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    return task;
  }

  private requireCommentWrite(role: OrgRole) {
    if (!canWriteComments(role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }

  private requireCommentMutate(actor: Actor, authorId: string) {
    if (actor.userId === authorId || canModerateComments(actor.role)) {
      return;
    }
    throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
  }
}
