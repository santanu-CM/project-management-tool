import type { OrgRole } from "@prisma/client";
import type { ProofAnnotationChange } from "@codersmind/event-contract";
import { parseDurationToMs, type AppConfig } from "../../config.js";
import { AppError, ErrorCode } from "../../errors.js";
import { AuditAction, type AuditWriteInput } from "../../lib/audit.js";
import type { Clock } from "../../lib/crypto.js";
import type { ObjectStore } from "../../lib/object-store.js";
import {
  isAllowedContentType,
  MAX_ATTACHMENT_BYTES,
  sanitizeFilename,
  sniffContentType,
} from "../attachments/attachments.files.js";
import { systemIdGenerator, type IdGenerator } from "../attachments/attachments.service.js";
import { buildDiscussionAttachmentKey } from "../discussions/discussions.attachments.js";
import { pickLatestVersion, proofFamilyRootId } from "../proofing/proofing.family.js";
import { normalizeGeometry } from "../proofing/proofing.geometry.js";
import {
  publishSafely,
  type DiscussionProofingEventPublisher,
  type PublishFailureHandler,
} from "./discussion-proofing.events.js";
import type {
  AnnotationPatch,
  DiscussionAnnotationRecord,
  DiscussionProofAttachmentRecord,
  DiscussionProofingRepository,
  DiscussionRef,
} from "./discussion-proofing.repository.js";
import { DEFAULT_ANNOTATION_PAGE_SIZE, MAX_ANNOTATION_PAGE } from "./discussion-proofing.schemas.js";

export type Actor = {
  orgId: string;
  projectId: string;
  userId: string;
  role: OrgRole;
};

function canSeeAllProjects(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canModerate(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canAnnotate(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member" || role === "client";
}

function canResolveAny(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member";
}

function canApprove(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "client";
}

function canUploadVersion(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member";
}

function isProofableType(contentType: string): boolean {
  return contentType.startsWith("image/") || contentType === "application/pdf";
}

function maxPageForContentType(contentType: string): number {
  return contentType === "application/pdf" ? MAX_ANNOTATION_PAGE : 1;
}

function toPublicAnnotation(row: DiscussionAnnotationRecord) {
  return {
    id: row.id,
    attachmentId: row.attachmentId,
    number: row.number,
    kind: row.kind,
    page: row.page,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    body: row.body,
    author: row.author,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy: row.resolvedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPublicProofAttachment(row: DiscussionProofAttachmentRecord) {
  return {
    id: row.id,
    projectId: row.projectId,
    discussionId: row.discussionId,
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

export class DiscussionProofingService {
  constructor(
    private readonly repo: DiscussionProofingRepository,
    private readonly store: ObjectStore,
    private readonly clock: Clock,
    private readonly events: DiscussionProofingEventPublisher,
    private readonly config: Pick<AppConfig, "r2PresignGetExpiresIn" | "r2PresignPutExpiresIn">,
    private readonly onPublishFailed: PublishFailureHandler = () => {},
    private readonly ids: IdGenerator = systemIdGenerator,
  ) {}

  async getProof(actor: Actor, discussionId: string, attachmentId: string) {
    const attachment = await this.requireProofable(actor, discussionId, attachmentId);
    const rootId = proofFamilyRootId(attachment);
    const family = await this.repo.listVersionFamily(actor.orgId, discussionId, rootId);
    const latest = pickLatestVersion(family);
    const isLatest = latest?.id === attachment.id;
    const annotationCount = await this.repo.countAnnotations(actor.orgId, attachmentId);
    const expiresInSeconds = Math.floor(parseDurationToMs(this.config.r2PresignGetExpiresIn) / 1000);
    const url = await this.store.presignGet({ key: attachment.r2Key, expiresInSeconds });
    const mutable = isLatest && attachment.approvalStatus === "pending";
    return {
      proofRootId: rootId,
      isLatest,
      attachment: toPublicProofAttachment(attachment),
      versions: family.map((row) => ({
        id: row.id,
        version: row.version,
        approvalStatus: row.approvalStatus,
        createdAt: row.createdAt.toISOString(),
      })),
      viewUrl: {
        url,
        expiresAt: new Date(this.clock.now().getTime() + expiresInSeconds * 1000).toISOString(),
      },
      annotationCount,
      permissions: {
        canAnnotate: canAnnotate(actor.role) && mutable,
        canModerate: canModerate(actor.role) && mutable,
        canResolveAny: canResolveAny(actor.role) && mutable,
        canApprove: canApprove(actor.role) && isLatest && attachment.approvalStatus === "pending",
        canUploadVersion: canUploadVersion(actor.role) && isLatest,
      },
    };
  }

  async setApproval(
    actor: Actor,
    discussionId: string,
    attachmentId: string,
    status: "approved" | "rejected",
  ) {
    await this.requireWritableDiscussion(actor, discussionId);
    const attachment = await this.requireProofable(actor, discussionId, attachmentId);
    if (!canApprove(actor.role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
    const family = await this.repo.listVersionFamily(
      actor.orgId,
      discussionId,
      proofFamilyRootId(attachment),
    );
    const latest = pickLatestVersion(family);
    if (!latest || latest.id !== attachment.id) {
      throw new AppError(ErrorCode.PROOF_VERSION_NOT_LATEST, "Approval applies to the latest version only", 409);
    }
    if (attachment.approvalStatus !== "pending") {
      throw new AppError(ErrorCode.PROOF_APPROVAL_INVALID, "This version was already decided", 409);
    }
    const updated = await this.repo.setApprovalDecision({
      orgId: actor.orgId,
      attachmentId,
      status,
      decidedByUserId: actor.userId,
      decidedAt: this.clock.now(),
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_PROOF_APPROVAL_CHANGED,
        resourceType: "discussion_attachment",
        resourceId: attachmentId,
        metadata: {
          discussionId,
          attachmentId,
          filename: attachment.originalFilename,
          version: attachment.version,
          status,
        },
      },
    });
    if (!updated) {
      throw new AppError(ErrorCode.PROOF_APPROVAL_INVALID, "This version was already decided", 409);
    }
    return toPublicProofAttachment(updated);
  }

  async initiateVersionUpload(
    actor: Actor,
    discussionId: string,
    attachmentId: string,
    input: { filename: string; contentType: string; byteSize: number; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    await this.requireWritableDiscussion(actor, discussionId);
    const attachment = await this.requireProofable(actor, discussionId, attachmentId);
    if (!canUploadVersion(actor.role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
    const family = await this.repo.listVersionFamily(
      actor.orgId,
      discussionId,
      proofFamilyRootId(attachment),
    );
    const latest = pickLatestVersion(family);
    if (!latest || latest.id !== attachment.id) {
      throw new AppError(ErrorCode.PROOF_VERSION_NOT_LATEST, "Upload a new version from the latest file only", 409);
    }
    this.requireDeclaredFile(input);
    const newId = this.ids.uuid();
    const originalFilename = sanitizeFilename(input.filename);
    const key = buildDiscussionAttachmentKey({
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      attachmentId: newId,
      filename: originalFilename,
    });
    const expiresInSeconds = Math.floor(parseDurationToMs(this.config.r2PresignPutExpiresIn) / 1000);
    const uploadUrl = await this.store.presignPut({
      key,
      contentType: input.contentType,
      byteSize: input.byteSize,
      expiresInSeconds,
    });
    return {
      attachmentId: newId,
      uploadUrl,
      requiredHeaders: {
        "Content-Type": input.contentType,
        "Content-Length": String(input.byteSize),
      },
      expiresAt: new Date(this.clock.now().getTime() + expiresInSeconds * 1000).toISOString(),
    };
  }

  async completeVersionUpload(
    actor: Actor,
    discussionId: string,
    fromAttachmentId: string,
    input: {
      attachmentId: string;
      filename: string;
      contentType: string;
      byteSize: number;
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    const discussion = await this.requireWritableDiscussion(actor, discussionId);
    const attachment = await this.requireProofable(actor, discussionId, fromAttachmentId);
    if (!canUploadVersion(actor.role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
    const rootId = proofFamilyRootId(attachment);
    const family = await this.repo.listVersionFamily(actor.orgId, discussionId, rootId);
    const latest = pickLatestVersion(family);
    if (!latest || latest.id !== fromAttachmentId) {
      throw new AppError(ErrorCode.PROOF_VERSION_NOT_LATEST, "Upload a new version from the latest file only", 409);
    }
    const existing = await this.repo.findAttachment(actor.orgId, discussionId, input.attachmentId);
    if (existing) {
      return toPublicProofAttachment(existing);
    }
    if (!attachment.messageId) {
      throw new AppError(ErrorCode.DISCUSSION_PROOF_NOT_SUPPORTED, "This file cannot be proofed", 400);
    }
    this.requireDeclaredFile(input);
    const originalFilename = sanitizeFilename(input.filename);
    const key = buildDiscussionAttachmentKey({
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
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
    const row = await this.repo.createVersionRow({
      id: input.attachmentId,
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      messageId: attachment.messageId,
      proofRootId: rootId,
      uploadedByUserId: actor.userId,
      r2Key: key,
      originalFilename,
      contentType: input.contentType,
      byteSize: input.byteSize,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_PROOF_VERSION_CREATED,
        resourceType: "discussion_attachment",
        resourceId: input.attachmentId,
        metadata: {
          discussionId,
          attachmentId: input.attachmentId,
          proofRootId: rootId,
          filename: originalFilename,
          version: latest.version + 1,
          versionFrom: attachment.version,
        },
      },
    });
    await this.fanOutProofEvent(discussion, () =>
      publishSafely(
        async () => {
          const base = {
            orgId: actor.orgId,
            projectId: actor.projectId,
            discussionId,
            attachmentId: row.id,
            proofRootId: rootId,
            version: row.version,
            contentType: row.contentType,
            uploadedByUserId: actor.userId,
            occurredAt: this.clock.now(),
          };
          if (discussion.visibility === "private") {
            const recipients = await this.privateReaderIds(discussion);
            for (const recipientUserId of recipients) {
              await this.events.fileUploaded({ ...base, recipientUserId });
            }
          } else {
            await this.events.fileUploaded(base);
          }
        },
        { event: "discussion_proof_file_uploaded", attachmentId: row.id },
        this.onPublishFailed,
      ),
    );
    return toPublicProofAttachment(row);
  }

  async listAnnotations(
    actor: Actor,
    discussionId: string,
    attachmentId: string,
    query: { cursor?: number; limit?: number },
  ) {
    await this.requireProofable(actor, discussionId, attachmentId);
    const limit = query.limit ?? DEFAULT_ANNOTATION_PAGE_SIZE;
    const rows = await this.repo.listAnnotations(actor.orgId, attachmentId, {
      afterNumber: query.cursor ?? 0,
      limit,
    });
    return {
      annotations: rows.map(toPublicAnnotation),
      nextCursor: rows.length === limit ? rows[rows.length - 1].number : null,
    };
  }

  async createAnnotation(
    actor: Actor,
    discussionId: string,
    attachmentId: string,
    input: {
      kind: "pin" | "rect";
      page?: number;
      x: number;
      y: number;
      width?: number;
      height?: number;
      body: string;
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    const discussion = await this.requireWritableDiscussion(actor, discussionId);
    const attachment = await this.requireProofable(actor, discussionId, attachmentId);
    if (!canAnnotate(actor.role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
    await this.requireMutableVersion(actor, discussionId, attachment);
    const geometry = normalizeGeometry(input, { maxPage: maxPageForContentType(attachment.contentType) });
    if (!geometry) {
      throw new AppError(ErrorCode.PROOF_ANNOTATION_INVALID, "Annotation position is invalid", 400);
    }
    const row = await this.repo.createAnnotation({
      orgId: actor.orgId,
      projectId: attachment.projectId,
      discussionId: attachment.discussionId,
      attachmentId,
      authorId: actor.userId,
      body: input.body,
      geometry,
      audit: this.audit(actor, attachment, AuditAction.DISCUSSION_PROOF_ANNOTATION_CREATED, null, {
        kind: geometry.kind,
      }),
    });
    await this.publishChange(actor, discussion, attachment, row.id, "created");
    return toPublicAnnotation(row);
  }

  async patchAnnotation(
    actor: Actor,
    discussionId: string,
    attachmentId: string,
    annotationId: string,
    input: { body?: string; resolved?: boolean; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    const discussion = await this.requireWritableDiscussion(actor, discussionId);
    const attachment = await this.requireProofable(actor, discussionId, attachmentId);
    await this.requireMutableVersion(actor, discussionId, attachment);
    const existing = await this.requireAnnotation(actor, attachmentId, annotationId);
    const isAuthor = existing.author.id === actor.userId;

    const patch: AnnotationPatch = {};
    const changes: ProofAnnotationChange[] = [];
    const audits: AuditWriteInput[] = [];
    if (input.body !== undefined && input.body !== existing.body) {
      if (!isAuthor) {
        throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Only the author can edit an annotation", 403);
      }
      patch.body = input.body;
      changes.push("updated");
      audits.push(this.audit(actor, attachment, AuditAction.DISCUSSION_PROOF_ANNOTATION_UPDATED, existing, {}));
    }
    if (input.resolved !== undefined && input.resolved !== (existing.resolvedAt !== null)) {
      if (!isAuthor && !canResolveAny(actor.role)) {
        throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
      }
      patch.resolved = input.resolved ? { at: this.clock.now(), byUserId: actor.userId } : null;
      changes.push(input.resolved ? "resolved" : "reopened");
      audits.push(
        this.audit(actor, attachment, AuditAction.DISCUSSION_PROOF_ANNOTATION_RESOLVED, existing, {
          resolved: input.resolved,
        }),
      );
    }
    if (changes.length === 0) {
      return toPublicAnnotation(existing);
    }
    const updated = await this.repo.updateAnnotation({
      orgId: actor.orgId,
      attachmentId,
      annotationId,
      patch,
      audits,
    });
    if (!updated) {
      throw new AppError(ErrorCode.PROOF_ANNOTATION_NOT_FOUND, "Annotation not found", 404);
    }
    for (const change of changes) {
      await this.publishChange(actor, discussion, attachment, annotationId, change);
    }
    return toPublicAnnotation(updated);
  }

  async deleteAnnotation(actor: Actor, discussionId: string, attachmentId: string, annotationId: string) {
    const discussion = await this.requireWritableDiscussion(actor, discussionId);
    const attachment = await this.requireProofable(actor, discussionId, attachmentId);
    await this.requireMutableVersion(actor, discussionId, attachment);
    const existing = await this.requireAnnotation(actor, attachmentId, annotationId);
    if (existing.author.id !== actor.userId && !canModerate(actor.role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
    const deleted = await this.repo.deleteAnnotation({
      orgId: actor.orgId,
      attachmentId,
      annotationId,
      audit: this.audit(actor, attachment, AuditAction.DISCUSSION_PROOF_ANNOTATION_DELETED, existing, {}),
    });
    if (!deleted) {
      throw new AppError(ErrorCode.PROOF_ANNOTATION_NOT_FOUND, "Annotation not found", 404);
    }
    await this.publishChange(actor, discussion, attachment, annotationId, "deleted");
    return { id: annotationId };
  }

  private audit(
    actor: Actor,
    attachment: DiscussionProofAttachmentRecord,
    action: string,
    annotation: DiscussionAnnotationRecord | null,
    extra: Record<string, unknown>,
  ): AuditWriteInput {
    return {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      action,
      resourceType: "discussion_proof_annotation",
      resourceId: annotation?.id ?? null,
      metadata: {
        discussionId: attachment.discussionId,
        attachmentId: attachment.id,
        filename: attachment.originalFilename,
        ...(annotation ? { annotationId: annotation.id, number: annotation.number } : {}),
        ...extra,
      },
    };
  }

  private async publishChange(
    actor: Actor,
    discussion: DiscussionRef,
    attachment: DiscussionProofAttachmentRecord,
    annotationId: string,
    change: ProofAnnotationChange,
  ) {
    await this.fanOutProofEvent(discussion, () =>
      publishSafely(
        async () => {
          const base = {
            orgId: actor.orgId,
            projectId: attachment.projectId,
            discussionId: attachment.discussionId,
            attachmentId: attachment.id,
            annotationId,
            change,
            actorUserId: actor.userId,
            occurredAt: this.clock.now(),
          };
          if (discussion.visibility === "private") {
            for (const recipientUserId of await this.privateReaderIds(discussion)) {
              await this.events.annotationChanged({ ...base, recipientUserId });
            }
          } else {
            await this.events.annotationChanged(base);
          }
        },
        { event: "discussion_proof_annotation_changed", attachmentId: attachment.id, annotationId, change },
        this.onPublishFailed,
      ),
    );
  }

  private async fanOutProofEvent(_discussion: DiscussionRef, run: () => Promise<void>) {
    await run();
  }

  private async privateReaderIds(discussion: DiscussionRef) {
    const [participants, admins] = await Promise.all([
      this.repo.listEligibleParticipantIds(discussion.orgId, discussion.projectId, discussion.id),
      this.repo.listActiveAdminManagerIds(discussion.orgId),
    ]);
    return new Set([...participants, ...admins]);
  }

  private async requireAnnotation(actor: Actor, attachmentId: string, annotationId: string) {
    const row = await this.repo.findAnnotation(actor.orgId, attachmentId, annotationId);
    if (!row) {
      throw new AppError(ErrorCode.PROOF_ANNOTATION_NOT_FOUND, "Annotation not found", 404);
    }
    return row;
  }

  private requireDeclaredFile(input: { contentType: string; byteSize: number }) {
    if (!isAllowedContentType(input.contentType)) {
      throw new AppError(ErrorCode.ATTACHMENT_INVALID_TYPE, "File type is not allowed", 400);
    }
    if (input.byteSize < 1 || input.byteSize > MAX_ATTACHMENT_BYTES) {
      throw new AppError(ErrorCode.ATTACHMENT_TOO_LARGE, "File is too large", 400);
    }
  }

  private async requireMutableVersion(
    actor: Actor,
    discussionId: string,
    attachment: DiscussionProofAttachmentRecord,
  ) {
    const family = await this.repo.listVersionFamily(
      actor.orgId,
      discussionId,
      proofFamilyRootId(attachment),
    );
    const latest = pickLatestVersion(family);
    if (!latest || latest.id !== attachment.id) {
      throw new AppError(ErrorCode.PROOF_VERSION_NOT_LATEST, "Older versions are read-only", 409);
    }
    if (attachment.approvalStatus !== "pending") {
      throw new AppError(ErrorCode.PROOF_VERSION_DECIDED, "This version is read-only after approval decision", 409);
    }
  }

  private async requireVisibleProject(actor: Actor) {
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
  }

  private async requireReadableDiscussion(actor: Actor, discussionId: string): Promise<DiscussionRef> {
    await this.requireVisibleProject(actor);
    const discussion = await this.repo.findDiscussion(actor.orgId, actor.projectId, discussionId);
    if (!discussion) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    await this.assertPrivateReadable(actor, discussion);
    if (discussion.deletedAt && !canModerate(actor.role)) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return discussion;
  }

  private async requireWritableDiscussion(actor: Actor, discussionId: string): Promise<DiscussionRef> {
    await this.requireVisibleProject(actor);
    const discussion = await this.repo.findDiscussion(actor.orgId, actor.projectId, discussionId);
    if (!discussion) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    await this.assertPrivateReadable(actor, discussion);
    if (discussion.deletedAt) {
      throw new AppError(ErrorCode.DISCUSSION_TRASHED, "Discussion is in trash", 409);
    }
    if (discussion.archivedAt) {
      throw new AppError(ErrorCode.DISCUSSION_ARCHIVED, "Discussion is archived", 409);
    }
    return discussion;
  }

  private async assertPrivateReadable(actor: Actor, discussion: DiscussionRef) {
    if (discussion.visibility !== "private" || canModerate(actor.role)) {
      return;
    }
    const participant = await this.repo.isParticipant(actor.orgId, discussion.id, actor.userId);
    if (!participant) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
  }

  private async requireProofable(actor: Actor, discussionId: string, attachmentId: string) {
    await this.requireReadableDiscussion(actor, discussionId);
    const attachment = await this.repo.findAttachment(actor.orgId, discussionId, attachmentId);
    if (!attachment || attachment.projectId !== actor.projectId) {
      throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
    }
    if (attachment.messageId === null || !isProofableType(attachment.contentType)) {
      throw new AppError(ErrorCode.DISCUSSION_PROOF_NOT_SUPPORTED, "This file cannot be proofed", 400);
    }
    return attachment;
  }
}
