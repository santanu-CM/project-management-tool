import { randomUUID } from "node:crypto";
import type { OrgRole } from "@prisma/client";
import { parseDurationToMs, type AppConfig } from "../../config.js";
import { AppError, ErrorCode } from "../../errors.js";
import { AuditAction } from "../../lib/audit.js";
import type { Clock } from "../../lib/crypto.js";
import type { ObjectStore } from "../../lib/object-store.js";
import {
  noopProofingEventPublisher,
  publishSafely,
  type ProofingEventPublisher,
  type PublishFailureHandler,
} from "../proofing/proofing.events.js";
import {
  buildAttachmentKey,
  isAllowedContentType,
  MAX_ATTACHMENT_BYTES,
  sanitizeFilename,
  sniffContentType,
} from "./attachments.files.js";
import type { AttachmentRecord, AttachmentsRepository } from "./attachments.repository.js";

export type Actor = {
  orgId: string;
  projectId: string;
  userId: string;
  role: OrgRole;
};

export type IdGenerator = {
  uuid: () => string;
};

export const systemIdGenerator: IdGenerator = {
  uuid: () => randomUUID(),
};

function canSeeAllProjects(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canUploadAttachments(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member" || role === "client";
}

/** Files section is a task-write surface; clients attach files via comments only. */
function canUploadToFilesSection(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member";
}

function canDeleteAttachments(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member";
}

function canModerateComments(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function toPublicAttachment(row: AttachmentRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    taskId: row.taskId,
    commentId: row.commentId,
    kind: row.kind,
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

export class AttachmentsService {
  constructor(
    private readonly repo: AttachmentsRepository,
    private readonly store: ObjectStore,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly config: Pick<AppConfig, "r2PresignPutExpiresIn" | "r2PresignGetExpiresIn">,
    private readonly proofEvents: Pick<ProofingEventPublisher, "fileUploaded"> = noopProofingEventPublisher,
    private readonly onPublishFailed: PublishFailureHandler = () => {},
  ) {}

  async listAttachments(actor: Actor, taskId: string) {
    await this.requireVisibleTask(actor, taskId);
    const rows = await this.repo.listAttachments(actor.orgId, taskId);
    return rows.map(toPublicAttachment);
  }

  async initiateUpload(
    actor: Actor,
    taskId: string,
    input: { filename: string; contentType: string; byteSize: number; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleTask(actor, taskId);
    this.requireAttachmentUpload(actor.role);
    this.requireDeclaredFile(input);
    const attachmentId = this.ids.uuid();
    const originalFilename = sanitizeFilename(input.filename);
    const key = buildAttachmentKey({
      orgId: actor.orgId,
      projectId: actor.projectId,
      taskId,
      attachmentId,
      filename: originalFilename,
    });
    const expiresInSeconds = Math.floor(parseDurationToMs(this.config.r2PresignPutExpiresIn) / 1000);
    const uploadUrl = await this.store.presignPut({
      key,
      contentType: input.contentType,
      byteSize: input.byteSize,
      expiresInSeconds,
    });
    const expiresAt = new Date(this.clock.now().getTime() + expiresInSeconds * 1000).toISOString();
    return {
      attachmentId,
      key,
      uploadUrl,
      requiredHeaders: {
        "Content-Type": input.contentType,
        "Content-Length": String(input.byteSize),
      },
      expiresAt,
    };
  }

  async completeUpload(
    actor: Actor,
    taskId: string,
    input: {
      attachmentId: string;
      filename: string;
      contentType: string;
      byteSize: number;
      purpose?: "files";
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleTask(actor, taskId);
    this.requireAttachmentUpload(actor.role);
    if (input.purpose === "files" && !canUploadToFilesSection(actor.role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
    this.requireDeclaredFile(input);
    const existing = await this.repo.findAttachment(actor.orgId, taskId, input.attachmentId);
    if (existing) {
      return toPublicAttachment(existing);
    }
    const originalFilename = sanitizeFilename(input.filename);
    const key = buildAttachmentKey({
      orgId: actor.orgId,
      projectId: actor.projectId,
      taskId,
      attachmentId: input.attachmentId,
      filename: originalFilename,
    });
    const head = await this.store.head(key);
    if (!head) {
      throw new AppError(ErrorCode.ATTACHMENT_UPLOAD_INCOMPLETE, "Uploaded object was not found", 400);
    }
    if (head.contentLength !== input.byteSize) {
      throw new AppError(ErrorCode.ATTACHMENT_TYPE_MISMATCH, "Uploaded object size does not match", 400);
    }
    const prefix = await this.store.getRange(key, 0, 511);
    if (!prefix) {
      throw new AppError(ErrorCode.ATTACHMENT_UPLOAD_INCOMPLETE, "Uploaded object was not found", 400);
    }
    const sniffed = sniffContentType(prefix);
    if (!sniffed || sniffed !== input.contentType) {
      throw new AppError(ErrorCode.ATTACHMENT_TYPE_MISMATCH, "File contents do not match declared type", 400);
    }
    const row = await this.repo.createAttachment({
      id: input.attachmentId,
      orgId: actor.orgId,
      projectId: actor.projectId,
      taskId,
      uploadedByUserId: actor.userId,
      // Only an explicit, role-checked `purpose: "files"` creates a Files row.
      // Anything else is a comment upload and can never surface in Files.
      kind: input.purpose === "files" ? "file" : "comment",
      r2Key: key,
      originalFilename,
      contentType: input.contentType,
      byteSize: input.byteSize,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.ATTACHMENT_CREATED,
        resourceType: "attachment",
        resourceId: input.attachmentId,
        taskId,
        metadata: { attachmentId: input.attachmentId, filename: originalFilename },
      },
    });
    if (input.purpose === "files") {
      await publishSafely(
        () =>
          this.proofEvents.fileUploaded({
            orgId: actor.orgId,
            projectId: actor.projectId,
            taskId,
            attachmentId: row.id,
            proofRootId: row.id,
            version: row.version,
            contentType: row.contentType,
            uploadedByUserId: actor.userId,
            occurredAt: this.clock.now(),
          }),
        { event: "proof_file_uploaded", attachmentId: row.id },
        this.onPublishFailed,
      );
    }
    return toPublicAttachment(row);
  }

  async downloadAttachment(actor: Actor, taskId: string, attachmentId: string) {
    await this.requireVisibleTask(actor, taskId);
    const row = await this.repo.findAttachment(actor.orgId, taskId, attachmentId);
    if (!row) {
      throw new AppError(ErrorCode.ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
    }
    const expiresInSeconds = Math.floor(parseDurationToMs(this.config.r2PresignGetExpiresIn) / 1000);
    const downloadUrl = await this.store.presignGet({ key: row.r2Key, expiresInSeconds });
    return {
      id: row.id,
      downloadUrl,
      expiresAt: new Date(this.clock.now().getTime() + expiresInSeconds * 1000).toISOString(),
    };
  }

  async deleteAttachment(actor: Actor, taskId: string, attachmentId: string) {
    await this.requireVisibleTask(actor, taskId);
    const row = await this.repo.findAttachment(actor.orgId, taskId, attachmentId);
    if (!row) {
      throw new AppError(ErrorCode.ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
    }
    await this.requireAttachmentDelete(actor, row);
    const audit = {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      action: AuditAction.ATTACHMENT_DELETED,
      resourceType: "attachment",
      resourceId: attachmentId,
      taskId,
      metadata: { attachmentId, filename: row.originalFilename },
    };
    if (row.kind === "file") {
      const family = await this.repo.deleteAttachmentFamily(actor.orgId, taskId, attachmentId, audit);
      if (!family) {
        throw new AppError(ErrorCode.ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
      }
      for (const key of family.r2Keys) {
        try {
          await this.store.delete(key);
        } catch {
          // Best-effort object cleanup after DB delete (version family).
        }
      }
      return { id: attachmentId };
    }
    await this.store.delete(row.r2Key);
    const deleted = await this.repo.deleteAttachment(actor.orgId, taskId, attachmentId, audit);
    if (!deleted) {
      throw new AppError(ErrorCode.ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
    }
    return { id: attachmentId };
  }

  private requireDeclaredFile(input: { contentType: string; byteSize: number }) {
    if (!isAllowedContentType(input.contentType)) {
      throw new AppError(ErrorCode.ATTACHMENT_INVALID_TYPE, "File type is not allowed", 400);
    }
    if (input.byteSize < 1 || input.byteSize > MAX_ATTACHMENT_BYTES) {
      throw new AppError(ErrorCode.ATTACHMENT_TOO_LARGE, "File is too large", 400);
    }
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

  private requireAttachmentUpload(role: OrgRole) {
    if (!canUploadAttachments(role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }

  private async requireAttachmentDelete(actor: Actor, row: AttachmentRecord) {
    // Files-section management: admin|manager|member may delete any attachment.
    if (canDeleteAttachments(actor.role)) {
      return;
    }
    // Clients never remove Files-section rows.
    if (row.kind === "file") {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
    // A comment upload not linked yet is the uploader's own draft (e.g. they
    // cancelled the comment): only that uploader may discard it.
    if (!row.commentId) {
      if (row.uploadedByUserId !== actor.userId) {
        throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
      }
      return;
    }
    // Linked: clients may only remove attachments on comments they authored,
    // matching comment edit/delete.
    const authorId = await this.repo.findCommentAuthor(actor.orgId, row.taskId, row.commentId);
    if (!authorId) {
      throw new AppError(ErrorCode.ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
    }
    if (actor.userId !== authorId && !canModerateComments(actor.role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }
}
