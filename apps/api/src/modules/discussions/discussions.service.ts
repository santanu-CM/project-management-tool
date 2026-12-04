import type { OrgRole } from "@prisma/client";
import { Prisma as PrismaNS } from "@prisma/client";
import { parseDurationToMs, type AppConfig } from "../../config.js";
import type { Clock } from "../../lib/crypto.js";
import { AppError, ErrorCode } from "../../errors.js";
import { AuditAction } from "../../lib/audit.js";
import type { ObjectStore } from "../../lib/object-store.js";
import {
  MAX_ATTACHMENT_BYTES,
  isAllowedContentType,
  sanitizeFilename,
  sniffContentType,
} from "../attachments/attachments.files.js";
import type { IdGenerator } from "../attachments/attachments.service.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import {
  DiscussionAttachmentLimitError,
  DiscussionAttachmentLinkError,
  DiscussionMessageEmptyError,
  MAX_ATTACHMENTS_PER_MESSAGE,
  buildDiscussionAttachmentKey,
} from "./discussions.attachments.js";
import type {
  DiscussionAttachmentRecord,
  DiscussionAttachmentsRepository,
} from "./discussions.attachments.repository.js";
import type { DiscussionEventPublisher } from "./discussions.events.js";
import {
  MAX_DISCUSSION_PARTICIPANTS,
  isDiscussionParentMissing,
  isReactionMessageMissing,
  type DiscussionCategoryRecord,
  type DiscussionLifecycle,
  type DiscussionMessageRecord,
  type DiscussionReactionType,
  type DiscussionRecord,
  type DiscussionVisibility,
  type DiscussionsRepository,
} from "./discussions.repository.js";
import { DISCUSSION_REACTION_TYPES } from "./discussions.schemas.js";

export type Actor = {
  orgId: string;
  projectId: string;
  userId: string;
  role: OrgRole;
};

function canSeeAllProjects(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canWriteDiscussions(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member" || role === "client";
}

function canModerate(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string, label: string): { at: Date; id: string } {
  let raw: string;
  try {
    raw = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    throw new AppError(ErrorCode.VALIDATION_ERROR, `Invalid ${label} cursor`, 400);
  }
  const sep = raw.lastIndexOf("|");
  if (sep <= 0) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, `Invalid ${label} cursor`, 400);
  }
  const atIso = raw.slice(0, sep);
  const id = raw.slice(sep + 1);
  const at = new Date(atIso);
  if (!id || Number.isNaN(at.getTime())) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, `Invalid ${label} cursor`, 400);
  }
  return { at, id };
}

function toPublicCategory(row: DiscussionCategoryRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    name: row.name,
    color: row.color,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPublicDiscussion(row: DiscussionRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    title: row.title,
    visibility: row.visibility,
    participantCount: row.participantCount,
    categoryId: row.categoryId,
    createdByUserId: row.createdByUserId,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    messageCount: row.messageCount,
    createdBy: row.createdBy,
    category: row.category,
  };
}

export type ReactionSummary = {
  type: DiscussionReactionType;
  count: number;
  reactedByMe: boolean;
};

/** Metadata only - the storage key and URLs never leave the service. */
export function toPublicAttachment(row: DiscussionAttachmentRecord) {
  return {
    id: row.id,
    discussionId: row.discussionId,
    messageId: row.messageId,
    uploadedByUserId: row.uploadedByUserId,
    originalFilename: row.originalFilename,
    contentType: row.contentType,
    byteSize: row.byteSize,
    version: row.version,
    approvalStatus: row.approvalStatus,
    proofRootId: row.proofRootId,
    createdAt: row.createdAt.toISOString(),
  };
}

type PublicAttachment = ReturnType<typeof toPublicAttachment>;

/** `replyCount` is present on top-level messages only; replies never carry it. */
function toPublicMessage(
  row: DiscussionMessageRecord,
  reactions: ReactionSummary[] = [],
  replyCount = 0,
  attachments: PublicAttachment[] = [],
) {
  return {
    id: row.id,
    orgId: row.orgId,
    discussionId: row.discussionId,
    parentMessageId: row.parentMessageId,
    ...(row.parentMessageId === null ? { replyCount } : {}),
    authorId: row.authorId,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    author: row.author,
    reactions,
    attachments,
  };
}

function mapAttachmentTxError(error: unknown): never {
  if (error instanceof DiscussionAttachmentLinkError) {
    throw new AppError(
      ErrorCode.DISCUSSION_ATTACHMENT_INVALID,
      "One or more attachments cannot be used on this message",
      400,
    );
  }
  if (error instanceof DiscussionAttachmentLimitError) {
    throw new AppError(
      ErrorCode.DISCUSSION_ATTACHMENT_LIMIT,
      `A message can have at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments`,
      400,
    );
  }
  if (error instanceof DiscussionMessageEmptyError) {
    throw new AppError(
      ErrorCode.DISCUSSION_MESSAGE_EMPTY,
      "A message needs text or at least one attachment",
      409,
    );
  }
  throw error;
}

export type DiscussionAttachmentDeps = {
  repo: DiscussionAttachmentsRepository;
  store: ObjectStore;
  ids: IdGenerator;
  config: Pick<AppConfig, "r2PresignPutExpiresIn" | "r2PresignGetExpiresIn">;
  /** Best-effort storage cleanup failed after the DB rows were already removed. */
  onStorageDeleteFailed?: (
    meta: { orgId: string; discussionId: string; attachmentId: string },
    error: unknown,
  ) => void;
};

export class DiscussionsService {
  constructor(
    private readonly repo: DiscussionsRepository,
    private readonly events: DiscussionEventPublisher,
    private readonly clock: Clock,
    private readonly notifications?: Pick<
      NotificationsService,
      "createDiscussionMention" | "createDiscussionSubscription"
    >,
    private readonly attachments?: DiscussionAttachmentDeps,
  ) {}

  async listDiscussions(
    actor: Actor,
    query: {
      limit: number;
      cursor?: string;
      lifecycle: DiscussionLifecycle;
      categoryId?: string;
      uncategorized?: boolean;
    },
  ) {
    await this.requireVisibleProject(actor);
    if (query.lifecycle === "trashed" && !canModerate(actor.role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
    if (query.categoryId) {
      const cat = await this.repo.findCategory(actor.orgId, actor.projectId, query.categoryId);
      if (!cat) {
        throw new AppError(ErrorCode.DISCUSSION_CATEGORY_NOT_FOUND, "Category not found", 404);
      }
    }
    const decoded = query.cursor ? decodeCursor(query.cursor, "discussions") : null;
    const rows = await this.repo.listDiscussions({
      orgId: actor.orgId,
      projectId: actor.projectId,
      lifecycle: query.lifecycle,
      categoryId: query.categoryId,
      uncategorized: query.uncategorized,
      limit: query.limit + 1,
      cursorUpdatedAt: decoded?.at,
      cursorId: decoded?.id,
      includeAllPrivate: canModerate(actor.role),
      viewerUserId: actor.userId,
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];
    const nextCursor = hasMore && last ? encodeCursor(last.updatedAt, last.id) : null;
    return {
      discussions: page.map(toPublicDiscussion),
      nextCursor,
    };
  }

  async createDiscussion(
    actor: Actor,
    input: {
      title: string;
      categoryId?: string | null;
      visibility?: DiscussionVisibility;
      participantUserIds?: string[];
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireWrite(actor.role);
    const visibility = input.visibility ?? "public";
    if (input.categoryId) {
      await this.requireCategory(actor, input.categoryId);
    }
    const participantUserIds =
      visibility === "private"
        ? await this.resolveParticipantSet(actor, input.participantUserIds ?? [], actor.userId)
        : [];
    if (visibility === "public" && (input.participantUserIds?.length ?? 0) > 0) {
      throw new AppError(
        ErrorCode.DISCUSSION_NOT_PRIVATE,
        "Participants can only be set on a private discussion",
        409,
      );
    }
    const row = await this.repo.createDiscussion({
      orgId: actor.orgId,
      projectId: actor.projectId,
      title: input.title,
      visibility,
      categoryId: input.categoryId ?? null,
      createdByUserId: actor.userId,
      participantUserIds,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_CREATED,
        resourceType: "discussion",
        resourceId: null,
        metadata: {
          projectId: actor.projectId,
          categoryId: input.categoryId ?? null,
          visibility,
        },
      },
    });
    return toPublicDiscussion(row);
  }

  async getDiscussion(actor: Actor, discussionId: string) {
    await this.requireVisibleProject(actor);
    const row = await this.repo.findDiscussion(actor.orgId, actor.projectId, discussionId);
    if (!row) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    await this.assertPrivateReadable(actor, row);
    if (row.deletedAt && !canModerate(actor.role)) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return toPublicDiscussion(row);
  }

  async patchDiscussion(
    actor: Actor,
    discussionId: string,
    input: {
      title?: string;
      categoryId?: string | null;
      visibility?: DiscussionVisibility;
      participantUserIds?: string[];
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    const row = await this.requireEditableDiscussion(actor, discussionId);
    const touchesAccess =
      input.visibility !== undefined || input.participantUserIds !== undefined;
    if (input.title !== undefined || touchesAccess) {
      this.requireTopicMutate(actor, row.createdByUserId);
    } else if (input.categoryId !== undefined) {
      this.requireWrite(actor.role);
    }
    if (input.categoryId) {
      await this.requireCategory(actor, input.categoryId);
    }
    const nextVisibility = input.visibility ?? row.visibility;
    const becomingPrivate = input.visibility === "private" && row.visibility !== "private";
    let participantUserIds: string[] | undefined;
    if (input.participantUserIds !== undefined || becomingPrivate) {
      if (nextVisibility !== "private") {
        throw new AppError(
          ErrorCode.DISCUSSION_NOT_PRIVATE,
          "Participants can only be set on a private discussion",
          409,
        );
      }
      participantUserIds = await this.resolveParticipantSet(
        actor,
        input.participantUserIds ?? [],
        row.createdByUserId,
      );
    }
    const updated = await this.repo.updateDiscussion({
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      title: input.title,
      categoryId: input.categoryId,
      visibility: input.visibility,
      participantUserIds,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_UPDATED,
        resourceType: "discussion",
        resourceId: discussionId,
        metadata: {
          discussionId,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
        },
      },
    });
    if (!updated) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return toPublicDiscussion(updated);
  }

  async archiveDiscussion(actor: Actor, discussionId: string) {
    this.requireModerate(actor.role);
    const row = await this.requireVisibleDiscussion(actor, discussionId, { allowTrashed: false });
    if (row.deletedAt) {
      throw new AppError(ErrorCode.DISCUSSION_TRASHED, "Discussion is in trash", 409);
    }
    if (row.archivedAt) {
      return toPublicDiscussion(row);
    }
    const updated = await this.repo.updateDiscussion({
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      archivedAt: this.clock.now(),
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_ARCHIVED,
        resourceType: "discussion",
        resourceId: discussionId,
        metadata: { discussionId },
      },
    });
    if (!updated) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return toPublicDiscussion(updated);
  }

  async unarchiveDiscussion(actor: Actor, discussionId: string) {
    this.requireModerate(actor.role);
    const row = await this.requireVisibleDiscussion(actor, discussionId, { allowTrashed: false });
    if (row.deletedAt) {
      throw new AppError(ErrorCode.DISCUSSION_TRASHED, "Discussion is in trash", 409);
    }
    if (!row.archivedAt) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_ARCHIVED, "Discussion is not archived", 409);
    }
    const updated = await this.repo.updateDiscussion({
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      archivedAt: null,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_UNARCHIVED,
        resourceType: "discussion",
        resourceId: discussionId,
        metadata: { discussionId },
      },
    });
    if (!updated) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return toPublicDiscussion(updated);
  }

  async trashDiscussion(actor: Actor, discussionId: string) {
    this.requireModerate(actor.role);
    const row = await this.requireVisibleDiscussion(actor, discussionId, { allowTrashed: true });
    if (row.deletedAt) {
      return toPublicDiscussion(row);
    }
    const updated = await this.repo.updateDiscussion({
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      deletedAt: this.clock.now(),
      clearArchivedAt: true,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_TRASHED,
        resourceType: "discussion",
        resourceId: discussionId,
        metadata: { discussionId },
      },
    });
    if (!updated) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return toPublicDiscussion(updated);
  }

  async restoreDiscussion(actor: Actor, discussionId: string) {
    this.requireModerate(actor.role);
    const row = await this.requireVisibleDiscussion(actor, discussionId, { allowTrashed: true });
    if (!row.deletedAt) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_TRASHED, "Discussion is not in trash", 409);
    }
    const updated = await this.repo.updateDiscussion({
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      deletedAt: null,
      clearArchivedAt: true,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_RESTORED,
        resourceType: "discussion",
        resourceId: discussionId,
        metadata: { discussionId },
      },
    });
    if (!updated) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return toPublicDiscussion(updated);
  }

  async listMessages(
    actor: Actor,
    discussionId: string,
    query: { limit: number; cursor?: string },
  ) {
    await this.requireReadableDiscussion(actor, discussionId);
    const page = await this.messagePage(actor, discussionId, null, query);
    const ids = page.rows.map((row) => row.id);
    const [replyCounts, reactions, attachments] = await Promise.all([
      this.repo.countReplies(actor.orgId, discussionId, ids),
      this.reactionSummaries(actor, discussionId, ids),
      this.attachmentsByMessage(actor, discussionId, ids),
    ]);
    return {
      messages: page.rows.map((row) =>
        toPublicMessage(
          row,
          reactions.get(row.id),
          replyCounts.get(row.id) ?? 0,
          attachments.get(row.id),
        ),
      ),
      nextCursor: page.nextCursor,
    };
  }

  async listReplies(
    actor: Actor,
    discussionId: string,
    parentMessageId: string,
    query: { limit: number; cursor?: string },
  ) {
    await this.requireReadableDiscussion(actor, discussionId);
    await this.requireThreadRoot(actor, discussionId, parentMessageId);
    const page = await this.messagePage(actor, discussionId, parentMessageId, query);
    const ids = page.rows.map((row) => row.id);
    const [reactions, attachments] = await Promise.all([
      this.reactionSummaries(actor, discussionId, ids),
      this.attachmentsByMessage(actor, discussionId, ids),
    ]);
    return {
      messages: page.rows.map((row) =>
        toPublicMessage(row, reactions.get(row.id), 0, attachments.get(row.id)),
      ),
      nextCursor: page.nextCursor,
    };
  }

  async createMessage(
    actor: Actor,
    discussionId: string,
    input: {
      body: string;
      mentionUserIds?: string[];
      attachmentIds?: string[];
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    const discussion = await this.requireWritableDiscussion(actor, discussionId);
    this.requireWrite(actor.role);
    return this.postMessage(actor, discussion, null, input);
  }

  async createReply(
    actor: Actor,
    discussionId: string,
    parentMessageId: string,
    input: {
      body: string;
      mentionUserIds?: string[];
      attachmentIds?: string[];
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    const discussion = await this.requireWritableDiscussion(actor, discussionId);
    this.requireWrite(actor.role);
    await this.requireThreadRoot(actor, discussionId, parentMessageId);
    return this.postMessage(actor, discussion, parentMessageId, input);
  }

  /** Newest page first (DESC), returned chronologically; cursor = older. */
  private async messagePage(
    actor: Actor,
    discussionId: string,
    parentMessageId: string | null,
    query: { limit: number; cursor?: string },
  ) {
    const decoded = query.cursor ? decodeCursor(query.cursor, "messages") : null;
    const rows = await this.repo.listMessages({
      orgId: actor.orgId,
      discussionId,
      parentMessageId,
      limit: query.limit + 1,
      cursorCreatedAt: decoded?.at,
      cursorId: decoded?.id,
    });
    const hasMore = rows.length > query.limit;
    const pageDesc = hasMore ? rows.slice(0, query.limit) : rows;
    const last = pageDesc[pageDesc.length - 1];
    const nextCursor = hasMore && last ? encodeCursor(last.createdAt, last.id) : null;
    return { rows: [...pageDesc].reverse(), nextCursor };
  }

  /** Replies attach only to a top-level message in this discussion (one level). */
  private async requireThreadRoot(actor: Actor, discussionId: string, messageId: string) {
    const parent = await this.repo.findMessage(actor.orgId, discussionId, messageId);
    if (!parent) {
      throw new AppError(ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, "Discussion message not found", 404);
    }
    if (parent.parentMessageId !== null) {
      throw new AppError(
        ErrorCode.DISCUSSION_REPLY_NESTING,
        "Replies can only be added to a top-level message",
        400,
      );
    }
    return parent;
  }

  private async postMessage(
    actor: Actor,
    discussion: DiscussionRecord,
    parentMessageId: string | null,
    input: { body: string; mentionUserIds?: string[]; attachmentIds?: string[] },
  ) {
    const discussionId = discussion.id;
    const attachmentIds = [...new Set(input.attachmentIds ?? [])];
    const mentionIds = [...new Set(input.mentionUserIds ?? [])];
    const recipientIds = mentionIds.filter((id) => id !== actor.userId);
    const mentionables =
      recipientIds.length > 0
        ? await this.repo.findMentionableUsers(actor.orgId, actor.projectId, recipientIds)
        : [];
    if (mentionables.length !== recipientIds.length) {
      throw new AppError(
        ErrorCode.DISCUSSION_MENTION_INVALID,
        "One or more mentioned users are not visible in this project",
        400,
      );
    }
    if (discussion.visibility === "private" && mentionables.length > 0) {
      const eligible = new Set(
        await this.repo.listEligibleParticipantIds(actor.orgId, actor.projectId, discussionId),
      );
      if (mentionables.some((user) => !eligible.has(user.id))) {
        throw new AppError(
          ErrorCode.DISCUSSION_MENTION_INVALID,
          "One or more mentioned users are not visible in this project",
          400,
        );
      }
    }

    const project = await this.repo.findProject(actor.orgId, actor.projectId);
    if (!project) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }

    let row: DiscussionMessageRecord;
    try {
      row = await this.repo.createMessage({
        orgId: actor.orgId,
        projectId: actor.projectId,
        discussionId,
        parentMessageId,
        authorId: actor.userId,
        body: input.body,
        ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
        audit: {
          orgId: actor.orgId,
          actorUserId: actor.userId,
          action: AuditAction.DISCUSSION_MESSAGE_CREATED,
          resourceType: "discussion_message",
          resourceId: null,
          metadata: {
            discussionId,
            projectId: actor.projectId,
            ...(parentMessageId ? { parentMessageId } : {}),
            ...(attachmentIds.length > 0 ? { attachmentCount: attachmentIds.length } : {}),
          },
        },
      });
    } catch (error) {
      if (parentMessageId && isDiscussionParentMissing(error)) {
        throw new AppError(
          ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND,
          "Discussion message not found",
          404,
        );
      }
      mapAttachmentTxError(error);
    }

    const occurredAt = this.clock.now();
    const authorName = row.author.name;

    // R = M ∪ S (mention wins). Author excluded. Batch lookups; per-recipient
    // notification + event after message TX (same task_assigned pattern as mentions).
    type FanOutRecipient = {
      id: string;
      name: string;
      email: string;
      reason: "mention" | "subscription";
    };
    const recipients = new Map<string, FanOutRecipient>();
    for (const mention of mentionables) {
      recipients.set(mention.id, { ...mention, reason: "mention" });
    }
    const subscribers = await this.subscribersWhoCanRead(
      discussion,
      await this.repo.findNotifiableSubscribers(
        actor.orgId,
        actor.projectId,
        discussionId,
        [actor.userId],
      ),
    );
    for (const sub of subscribers) {
      if (!recipients.has(sub.id)) {
        recipients.set(sub.id, { ...sub, reason: "subscription" });
      }
    }

    for (const recipient of recipients.values()) {
      if (this.notifications) {
        if (recipient.reason === "mention") {
          await this.notifications.createDiscussionMention({
            orgId: actor.orgId,
            userId: recipient.id,
            projectId: actor.projectId,
            projectName: project.name,
            discussionId,
            discussionTitle: discussion.title,
            messageId: row.id,
            authorUserId: actor.userId,
            authorName,
          });
        } else {
          await this.notifications.createDiscussionSubscription({
            orgId: actor.orgId,
            userId: recipient.id,
            projectId: actor.projectId,
            projectName: project.name,
            discussionId,
            discussionTitle: discussion.title,
            messageId: row.id,
            authorUserId: actor.userId,
            authorName,
          });
        }
      }
      await this.events.discussionNotify({
        orgId: actor.orgId,
        projectId: actor.projectId,
        projectName: project.name,
        discussionId,
        discussionTitle: discussion.title,
        messageId: row.id,
        authorUserId: actor.userId,
        authorName,
        recipientUserId: recipient.id,
        email: recipient.email,
        reason: recipient.reason,
        occurredAt,
      });
    }

    await this.publishPageSync(discussion, {
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      messageId: row.id,
      authorUserId: actor.userId,
      occurredAt,
      ...(parentMessageId ? { parentMessageId } : {}),
    });
    const attachments =
      attachmentIds.length > 0
        ? (await this.attachmentsByMessage(actor, discussionId, [row.id])).get(row.id)
        : [];
    return toPublicMessage(row, [], 0, attachments);
  }

  async subscribeMe(actor: Actor, discussionId: string) {
    const discussion = await this.requireVisibleDiscussion(actor, discussionId, {
      allowTrashed: true,
    });
    if (discussion.deletedAt) {
      if (!canModerate(actor.role)) {
        throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
      }
      throw new AppError(ErrorCode.DISCUSSION_TRASHED, "Discussion is in trash", 409);
    }
    if (discussion.archivedAt) {
      throw new AppError(ErrorCode.DISCUSSION_ARCHIVED, "Discussion is archived", 409);
    }
    this.requireWrite(actor.role);
    await this.repo.ensureSubscriber({
      orgId: actor.orgId,
      discussionId,
      userId: actor.userId,
    });
    return { subscribed: true };
  }

  async unsubscribeMe(actor: Actor, discussionId: string) {
    const discussion = await this.requireVisibleDiscussion(actor, discussionId, {
      allowTrashed: true,
    });
    if (discussion.deletedAt && !canModerate(actor.role)) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    // Archived: unsubscribe allowed. Trashed: moderators only (already gated above).
    this.requireWrite(actor.role);
    await this.repo.removeSubscriber({
      orgId: actor.orgId,
      discussionId,
      userId: actor.userId,
    });
    return { subscribed: false };
  }

  async listSubscribers(actor: Actor, discussionId: string) {
    const discussion = await this.requireReadableDiscussion(actor, discussionId);
    // subscribed = DB row (self), even if historical; list = active + project-visible only.
    // Private topics also require the subscriber can still read the topic.
    const [rows, subscribed] = await Promise.all([
      this.repo.listSubscribers(actor.orgId, actor.projectId, discussionId),
      this.repo.isSubscribed(actor.orgId, discussionId, actor.userId),
    ]);
    const visible = await this.subscribersWhoCanRead(discussion, rows);
    return {
      subscribed,
      subscribers: visible.map((row) => ({
        id: row.id,
        userId: row.userId,
        createdAt: row.createdAt.toISOString(),
        user: row.user,
      })),
    };
  }

  async listParticipants(actor: Actor, discussionId: string) {
    const discussion = await this.requireReadableDiscussion(actor, discussionId);
    if (discussion.visibility !== "private") {
      throw new AppError(
        ErrorCode.DISCUSSION_NOT_PRIVATE,
        "Participants are only listed for a private discussion",
        409,
      );
    }
    const rows = await this.repo.listParticipants(actor.orgId, actor.projectId, discussionId);
    return {
      participants: rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        createdAt: row.createdAt.toISOString(),
        user: row.user,
      })),
    };
  }

  async addParticipants(actor: Actor, discussionId: string, userIds: string[]) {
    const discussion = await this.requireEditableDiscussion(actor, discussionId);
    this.requireTopicMutate(actor, discussion.createdByUserId);
    if (discussion.visibility !== "private") {
      throw new AppError(
        ErrorCode.DISCUSSION_NOT_PRIVATE,
        "Participants can only be set on a private discussion",
        409,
      );
    }
    const unique = [...new Set(userIds)];
    const eligible = await this.repo.findMentionableUsers(actor.orgId, actor.projectId, unique);
    if (eligible.length !== unique.length) {
      throw new AppError(
        ErrorCode.DISCUSSION_PARTICIPANT_INVALID,
        "One or more participants are not visible in this project",
        400,
      );
    }
    const existing = await this.repo.listParticipantUserIds(actor.orgId, discussionId);
    const merged = new Set([...existing, ...unique]);
    if (discussion.createdByUserId) merged.add(discussion.createdByUserId);
    if (merged.size > MAX_DISCUSSION_PARTICIPANTS) {
      throw new AppError(
        ErrorCode.DISCUSSION_PARTICIPANT_LIMIT,
        "A private discussion can have at most 50 participants",
        400,
      );
    }
    await this.repo.addParticipants({
      orgId: actor.orgId,
      discussionId,
      userIds: unique,
    });
    const row = await this.repo.findDiscussion(actor.orgId, actor.projectId, discussionId);
    if (!row) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return toPublicDiscussion(row);
  }

  async removeParticipant(actor: Actor, discussionId: string, userId: string) {
    const discussion = await this.requireEditableDiscussion(actor, discussionId);
    this.requireTopicMutate(actor, discussion.createdByUserId);
    if (discussion.visibility !== "private") {
      throw new AppError(
        ErrorCode.DISCUSSION_NOT_PRIVATE,
        "Participants can only be set on a private discussion",
        409,
      );
    }
    if (userId === discussion.createdByUserId) {
      throw new AppError(
        ErrorCode.DISCUSSION_PARTICIPANT_REQUIRED,
        "The topic creator remains a participant",
        409,
      );
    }
    await this.repo.removeParticipant({
      orgId: actor.orgId,
      discussionId,
      userId,
    });
    const row = await this.repo.findDiscussion(actor.orgId, actor.projectId, discussionId);
    if (!row) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return toPublicDiscussion(row);
  }

  async patchMessage(
    actor: Actor,
    discussionId: string,
    messageId: string,
    input: {
      body: string;
      addAttachmentIds?: string[];
      removeAttachmentIds?: string[];
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    await this.requireWritableDiscussion(actor, discussionId);
    const existing = await this.repo.findMessage(actor.orgId, discussionId, messageId);
    if (!existing) {
      throw new AppError(ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, "Discussion message not found", 404);
    }
    this.requireMessageMutate(actor, existing.authorId);
    const addIds = [...new Set(input.addAttachmentIds ?? [])];
    const removeIds = [...new Set(input.removeAttachmentIds ?? [])];
    // Only the author changes a message's files; moderators may still edit text
    // or delete individual files through the attachment endpoint.
    if ((addIds.length > 0 || removeIds.length > 0) && actor.userId !== existing.authorId) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Only the author can change attachments", 403);
    }
    let removedRows: DiscussionAttachmentRecord[] = [];
    if (removeIds.length > 0) {
      removedRows = (
        await this.requireAttachmentDeps().repo.listLinkedByIds(actor.orgId, discussionId, removeIds)
      ).filter((row) => row.messageId === messageId);
      if (removedRows.length !== removeIds.length) {
        mapAttachmentTxError(new DiscussionAttachmentLinkError());
      }
    }
    let updated: DiscussionMessageRecord | null;
    try {
      updated = await this.repo.updateMessage({
        orgId: actor.orgId,
        discussionId,
        messageId,
        body: input.body,
        ...(addIds.length > 0 ? { addAttachmentIds: addIds, attachmentOwnerId: actor.userId } : {}),
        ...(removeIds.length > 0 ? { removeAttachmentIds: removeIds } : {}),
        audit: {
          orgId: actor.orgId,
          actorUserId: actor.userId,
          action: AuditAction.DISCUSSION_MESSAGE_UPDATED,
          resourceType: "discussion_message",
          resourceId: messageId,
          metadata: {
            discussionId,
            messageId,
            ...(addIds.length > 0 ? { addedAttachmentIds: addIds } : {}),
            ...(removeIds.length > 0 ? { removedAttachmentIds: removeIds } : {}),
          },
        },
      });
    } catch (error) {
      mapAttachmentTxError(error);
    }
    if (!updated) {
      throw new AppError(ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, "Discussion message not found", 404);
    }
    await this.removeStoredObjects(removedRows);
    const replyCount =
      updated.parentMessageId === null
        ? ((await this.repo.countReplies(actor.orgId, discussionId, [updated.id])).get(updated.id) ??
          0)
        : 0;
    const [reactions, attachments] = await Promise.all([
      this.reactionSummaries(actor, discussionId, [updated.id]),
      this.attachmentsByMessage(actor, discussionId, [updated.id]),
    ]);
    return toPublicMessage(
      updated,
      reactions.get(updated.id),
      replyCount,
      attachments.get(updated.id),
    );
  }

  /**
   * Reactions: same gates as posting (private -> 404, archived/trashed -> 409).
   * No notification, no realtime event, no `Discussion.updatedAt` bump.
   */
  async addReaction(
    actor: Actor,
    discussionId: string,
    messageId: string,
    type: DiscussionReactionType,
  ) {
    return this.changeReaction(actor, discussionId, messageId, type, "add");
  }

  async removeReaction(
    actor: Actor,
    discussionId: string,
    messageId: string,
    type: DiscussionReactionType,
  ) {
    return this.changeReaction(actor, discussionId, messageId, type, "remove");
  }

  private async changeReaction(
    actor: Actor,
    discussionId: string,
    messageId: string,
    type: DiscussionReactionType,
    op: "add" | "remove",
  ) {
    await this.requireWritableDiscussion(actor, discussionId);
    this.requireWrite(actor.role);
    const message = await this.repo.findMessage(actor.orgId, discussionId, messageId);
    if (!message) {
      throw new AppError(ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, "Discussion message not found", 404);
    }
    const input = {
      orgId: actor.orgId,
      discussionId,
      messageId,
      userId: actor.userId,
      type,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action:
          op === "add"
            ? AuditAction.DISCUSSION_MESSAGE_REACTION_ADDED
            : AuditAction.DISCUSSION_MESSAGE_REACTION_REMOVED,
        resourceType: "discussion_message",
        resourceId: messageId,
        metadata: {
          discussionId,
          messageId,
          type,
          ...(message.parentMessageId ? { parentMessageId: message.parentMessageId } : {}),
        },
      },
    };
    try {
      if (op === "add") {
        await this.repo.addReaction(input);
      } else {
        await this.repo.removeReaction(input);
      }
    } catch (error) {
      if (isReactionMessageMissing(error)) {
        throw new AppError(
          ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND,
          "Discussion message not found",
          404,
        );
      }
      throw error;
    }
    const reactions = await this.reactionSummaries(actor, discussionId, [messageId]);
    return { messageId, reactions: reactions.get(messageId) ?? [] };
  }

  /** Summaries per message in fixed type order; messages with no reactions are absent. */
  private async reactionSummaries(actor: Actor, discussionId: string, messageIds: string[]) {
    const rows = await this.repo.listReactionCounts(
      actor.orgId,
      discussionId,
      messageIds,
      actor.userId,
    );
    const byMessage = new Map<string, ReactionSummary[]>();
    for (const row of rows) {
      const list = byMessage.get(row.messageId) ?? [];
      list.push({ type: row.type, count: row.count, reactedByMe: row.reactedByMe });
      byMessage.set(row.messageId, list);
    }
    for (const list of byMessage.values()) {
      list.sort(
        (a, b) => DISCUSSION_REACTION_TYPES.indexOf(a.type) - DISCUSSION_REACTION_TYPES.indexOf(b.type),
      );
    }
    return byMessage;
  }

  async deleteMessage(actor: Actor, discussionId: string, messageId: string) {
    await this.requireWritableDiscussion(actor, discussionId);
    const existing = await this.repo.findMessage(actor.orgId, discussionId, messageId);
    if (!existing) {
      throw new AppError(ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, "Discussion message not found", 404);
    }
    this.requireMessageMutate(actor, existing.authorId);
    // Replies (and every attachment row on the message or its replies) are removed
    // by the DB cascade on the parent row; storage objects are cleaned up after.
    const deletedReplyCount =
      existing.parentMessageId === null
        ? ((await this.repo.countReplies(actor.orgId, discussionId, [messageId])).get(messageId) ??
          0)
        : 0;
    const doomedAttachments = this.attachments
      ? await this.attachments.repo.listForMessageTree(actor.orgId, discussionId, messageId)
      : [];
    const deleted = await this.repo.deleteMessage(actor.orgId, discussionId, messageId, {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      action: AuditAction.DISCUSSION_MESSAGE_DELETED,
      resourceType: "discussion_message",
      resourceId: messageId,
      metadata: {
        discussionId,
        messageId,
        ...(existing.parentMessageId
          ? { parentMessageId: existing.parentMessageId }
          : { deletedReplyCount }),
        ...(doomedAttachments.length > 0
          ? { deletedAttachmentCount: doomedAttachments.length }
          : {}),
      },
    });
    if (!deleted) {
      throw new AppError(ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, "Discussion message not found", 404);
    }
    await this.removeStoredObjects(doomedAttachments);
    return { id: messageId };
  }

  /**
   * Presigned direct upload. The storage key is built here from server
   * data and never returned; the client only learns the attachment id.
   */
  async initiateAttachmentUpload(
    actor: Actor,
    discussionId: string,
    input: { filename: string; contentType: string; byteSize: number; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    const deps = this.requireAttachmentDeps();
    await this.requireWritableDiscussion(actor, discussionId);
    this.requireWrite(actor.role);
    this.requireDeclaredFile(input);
    const attachmentId = deps.ids.uuid();
    const key = buildDiscussionAttachmentKey({
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      attachmentId,
      filename: input.filename,
    });
    const expiresInSeconds = Math.floor(parseDurationToMs(deps.config.r2PresignPutExpiresIn) / 1000);
    const uploadUrl = await deps.store.presignPut({
      key,
      contentType: input.contentType,
      byteSize: input.byteSize,
      expiresInSeconds,
    });
    return {
      attachmentId,
      uploadUrl,
      requiredHeaders: {
        "Content-Type": input.contentType,
        "Content-Length": String(input.byteSize),
      },
      expiresAt: new Date(this.clock.now().getTime() + expiresInSeconds * 1000).toISOString(),
    };
  }

  /** Verifies the stored object (size + magic bytes) and records it as the actor's draft. */
  async completeAttachmentUpload(
    actor: Actor,
    discussionId: string,
    input: {
      attachmentId: string;
      filename: string;
      contentType: string;
      byteSize: number;
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    const deps = this.requireAttachmentDeps();
    await this.requireWritableDiscussion(actor, discussionId);
    this.requireWrite(actor.role);
    this.requireDeclaredFile(input);
    const existing = await deps.repo.findAttachment(actor.orgId, discussionId, input.attachmentId);
    if (existing) {
      return this.ownCompletedAttachment(actor, existing);
    }
    const originalFilename = sanitizeFilename(input.filename);
    const key = buildDiscussionAttachmentKey({
      orgId: actor.orgId,
      projectId: actor.projectId,
      discussionId,
      attachmentId: input.attachmentId,
      filename: originalFilename,
    });
    const head = await deps.store.head(key);
    if (!head) {
      throw new AppError(ErrorCode.ATTACHMENT_UPLOAD_INCOMPLETE, "Uploaded object was not found", 400);
    }
    if (head.contentLength !== input.byteSize) {
      throw new AppError(ErrorCode.ATTACHMENT_TYPE_MISMATCH, "Uploaded object size does not match", 400);
    }
    const prefix = await deps.store.getRange(key, 0, 511);
    if (!prefix) {
      throw new AppError(ErrorCode.ATTACHMENT_UPLOAD_INCOMPLETE, "Uploaded object was not found", 400);
    }
    const sniffed = sniffContentType(prefix);
    if (!sniffed || sniffed !== input.contentType) {
      throw new AppError(ErrorCode.ATTACHMENT_TYPE_MISMATCH, "File contents do not match declared type", 400);
    }
    try {
      const row = await deps.repo.createAttachment({
        id: input.attachmentId,
        orgId: actor.orgId,
        projectId: actor.projectId,
        discussionId,
        uploadedByUserId: actor.userId,
        r2Key: key,
        originalFilename,
        contentType: input.contentType,
        byteSize: input.byteSize,
        audit: {
          orgId: actor.orgId,
          actorUserId: actor.userId,
          action: AuditAction.DISCUSSION_ATTACHMENT_CREATED,
          resourceType: "discussion_attachment",
          resourceId: input.attachmentId,
          metadata: {
            discussionId,
            attachmentId: input.attachmentId,
            filename: originalFilename,
          },
        },
      });
      return toPublicAttachment(row);
    } catch (error) {
      // Concurrent complete of the same upload: return the row that won.
      if (error instanceof PrismaNS.PrismaClientKnownRequestError && error.code === "P2002") {
        const winner = await deps.repo.findAttachment(actor.orgId, discussionId, input.attachmentId);
        if (winner) {
          return this.ownCompletedAttachment(actor, winner);
        }
        throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
      }
      throw error;
    }
  }

  /** Short-lived GET URLs for linked attachments in one call; unknown/draft ids are omitted. */
  async attachmentUrls(actor: Actor, discussionId: string, attachmentIds: string[]) {
    const deps = this.requireAttachmentDeps();
    await this.requireReadableDiscussion(actor, discussionId);
    const rows = await deps.repo.listLinkedByIds(actor.orgId, discussionId, attachmentIds);
    const expiresInSeconds = Math.floor(parseDurationToMs(deps.config.r2PresignGetExpiresIn) / 1000);
    const expiresAt = new Date(this.clock.now().getTime() + expiresInSeconds * 1000).toISOString();
    const urls = await Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        url: await deps.store.presignGet({ key: row.r2Key, expiresInSeconds }),
        expiresAt,
      })),
    );
    return { urls };
  }

  /** `inline` (default) opens in the browser; `attachment` saves under the original filename. */
  async downloadAttachment(
    actor: Actor,
    discussionId: string,
    attachmentId: string,
    options: { disposition?: "inline" | "attachment" } = {},
  ) {
    const deps = this.requireAttachmentDeps();
    await this.requireReadableDiscussion(actor, discussionId);
    const row = await deps.repo.findAttachment(actor.orgId, discussionId, attachmentId);
    if (!row || row.messageId === null) {
      throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
    }
    const expiresInSeconds = Math.floor(parseDurationToMs(deps.config.r2PresignGetExpiresIn) / 1000);
    const downloadUrl = await deps.store.presignGet({
      key: row.r2Key,
      expiresInSeconds,
      ...(options.disposition === "attachment" ? { downloadFilename: row.originalFilename } : {}),
    });
    return {
      id: row.id,
      downloadUrl,
      expiresAt: new Date(this.clock.now().getTime() + expiresInSeconds * 1000).toISOString(),
    };
  }

  /**
   * Draft: uploader only (others get 404). Posted: message author or admin|manager,
   * and never the last file of a message with no text.
   */
  async deleteAttachment(actor: Actor, discussionId: string, attachmentId: string) {
    const deps = this.requireAttachmentDeps();
    await this.requireWritableDiscussion(actor, discussionId);
    this.requireWrite(actor.role);
    const row = await deps.repo.findAttachment(actor.orgId, discussionId, attachmentId);
    if (!row) {
      throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
    }
    let linkedMessage: { body: string; authorId: string } | null = null;
    if (row.messageId === null) {
      if (row.uploadedByUserId !== actor.userId) {
        throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
      }
    } else {
      const message = await this.repo.findMessage(actor.orgId, discussionId, row.messageId);
      if (!message) {
        throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
      }
      linkedMessage = message;
      this.requireMessageMutate(actor, message.authorId);
    }
    if (row.messageId === null) {
      let deleted: boolean;
      try {
        deleted = await deps.repo.deleteAttachment({
          orgId: actor.orgId,
          discussionId,
          attachmentId,
          expectedMessageId: null,
          audit: {
            orgId: actor.orgId,
            actorUserId: actor.userId,
            action: AuditAction.DISCUSSION_ATTACHMENT_DELETED,
            resourceType: "discussion_attachment",
            resourceId: attachmentId,
            metadata: { discussionId, attachmentId, filename: row.originalFilename, draft: true },
          },
        });
      } catch (error) {
        mapAttachmentTxError(error);
      }
      if (!deleted) {
        throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
      }
      await this.removeStoredObjects([row]);
      return { id: attachmentId };
    }

    try {
      if (linkedMessage && linkedMessage.body.trim() === "") {
        const remaining = await deps.repo.listForMessages(actor.orgId, discussionId, [row.messageId!]);
        if (remaining.length <= 1) {
          throw new DiscussionMessageEmptyError();
        }
      }
    } catch (error) {
      mapAttachmentTxError(error);
    }

    const family = await deps.repo.deleteAttachmentFamily(actor.orgId, discussionId, attachmentId, {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      action: AuditAction.DISCUSSION_ATTACHMENT_DELETED,
      resourceType: "discussion_attachment",
      resourceId: attachmentId,
      metadata: {
        discussionId,
        attachmentId,
        filename: row.originalFilename,
        messageId: row.messageId,
      },
    });
    if (!family) {
      throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
    }
    await this.removeStoredObjects(
      family.r2Keys.map((r2Key) => ({ ...row, r2Key, id: attachmentId })),
    );
    return { id: attachmentId };
  }

  private ownCompletedAttachment(actor: Actor, row: DiscussionAttachmentRecord) {
    if (row.uploadedByUserId !== actor.userId) {
      throw new AppError(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, "Attachment not found", 404);
    }
    return toPublicAttachment(row);
  }

  private requireAttachmentDeps(): DiscussionAttachmentDeps {
    if (!this.attachments) {
      throw new Error("Discussion attachments are not configured");
    }
    return this.attachments;
  }

  private requireDeclaredFile(input: { contentType: string; byteSize: number }) {
    if (!isAllowedContentType(input.contentType)) {
      throw new AppError(ErrorCode.ATTACHMENT_INVALID_TYPE, "File type is not allowed", 400);
    }
    if (input.byteSize < 1 || input.byteSize > MAX_ATTACHMENT_BYTES) {
      throw new AppError(ErrorCode.ATTACHMENT_TOO_LARGE, "File is too large", 400);
    }
  }

  /** One query for every message on the page; messages without files are absent. */
  private async attachmentsByMessage(actor: Actor, discussionId: string, messageIds: string[]) {
    const byMessage = new Map<string, PublicAttachment[]>();
    if (!this.attachments || messageIds.length === 0) {
      return byMessage;
    }
    const rows = await this.attachments.repo.listForMessages(actor.orgId, discussionId, messageIds);
    for (const row of rows) {
      if (!row.messageId) continue;
      const list = byMessage.get(row.messageId) ?? [];
      list.push(toPublicAttachment(row));
      byMessage.set(row.messageId, list);
    }
    return byMessage;
  }

  /** DB rows are already gone; a failed object delete only leaves an unreferenced object. */
  private async removeStoredObjects(rows: DiscussionAttachmentRecord[]) {
    const deps = this.attachments;
    if (!deps) return;
    for (const row of rows) {
      try {
        await deps.store.delete(row.r2Key);
      } catch (error) {
        deps.onStorageDeleteFailed?.(
          { orgId: row.orgId, discussionId: row.discussionId, attachmentId: row.id },
          error,
        );
      }
    }
  }

  async listCategories(actor: Actor) {
    await this.requireVisibleProject(actor);
    const rows = await this.repo.listCategories(actor.orgId, actor.projectId);
    return { categories: rows.map(toPublicCategory) };
  }

  async createCategory(actor: Actor, input: { name: string; color?: string; bodyOrgId?: string }) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireModerate(actor.role);
    const existing = await this.repo.findCategoryByName(actor.orgId, actor.projectId, input.name);
    if (existing) {
      throw new AppError(ErrorCode.DISCUSSION_CATEGORY_EXISTS, "Category name already exists", 409);
    }
    const position = await this.repo.nextCategoryPosition(actor.orgId, actor.projectId);
    const row = await this.repo.createCategory({
      orgId: actor.orgId,
      projectId: actor.projectId,
      name: input.name,
      color: input.color ?? "#185ae8",
      position,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_CATEGORY_CREATED,
        resourceType: "discussion_category",
        resourceId: null,
        metadata: { projectId: actor.projectId, name: input.name },
      },
    });
    return toPublicCategory(row);
  }

  async patchCategory(
    actor: Actor,
    categoryId: string,
    input: { name?: string; color?: string; position?: number; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireModerate(actor.role);
    const existing = await this.repo.findCategory(actor.orgId, actor.projectId, categoryId);
    if (!existing) {
      throw new AppError(ErrorCode.DISCUSSION_CATEGORY_NOT_FOUND, "Category not found", 404);
    }
    if (input.name && input.name !== existing.name) {
      const clash = await this.repo.findCategoryByName(actor.orgId, actor.projectId, input.name);
      if (clash) {
        throw new AppError(ErrorCode.DISCUSSION_CATEGORY_EXISTS, "Category name already exists", 409);
      }
    }
    const updated = await this.repo.updateCategory({
      orgId: actor.orgId,
      projectId: actor.projectId,
      categoryId,
      name: input.name,
      color: input.color,
      position: input.position,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.DISCUSSION_CATEGORY_UPDATED,
        resourceType: "discussion_category",
        resourceId: categoryId,
        metadata: { categoryId },
      },
    });
    if (!updated) {
      throw new AppError(ErrorCode.DISCUSSION_CATEGORY_NOT_FOUND, "Category not found", 404);
    }
    return toPublicCategory(updated);
  }

  async deleteCategory(actor: Actor, categoryId: string) {
    await this.requireVisibleProject(actor);
    this.requireModerate(actor.role);
    const existing = await this.repo.findCategory(actor.orgId, actor.projectId, categoryId);
    if (!existing) {
      throw new AppError(ErrorCode.DISCUSSION_CATEGORY_NOT_FOUND, "Category not found", 404);
    }
    const deleted = await this.repo.deleteCategory(actor.orgId, actor.projectId, categoryId, {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      action: AuditAction.DISCUSSION_CATEGORY_DELETED,
      resourceType: "discussion_category",
      resourceId: categoryId,
      metadata: { categoryId, name: existing.name },
    });
    if (!deleted) {
      throw new AppError(ErrorCode.DISCUSSION_CATEGORY_NOT_FOUND, "Category not found", 404);
    }
    return { id: categoryId };
  }

  private async requireVisibleProject(actor: Actor) {
    const project = await this.repo.findProject(actor.orgId, actor.projectId);
    if (!project) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    if (!canSeeAllProjects(actor.role)) {
      const membership = await this.repo.findProjectMember(
        actor.orgId,
        actor.projectId,
        actor.userId,
      );
      if (!membership) {
        throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
      }
    }
  }

  private async requireCategory(actor: Actor, categoryId: string) {
    const cat = await this.repo.findCategory(actor.orgId, actor.projectId, categoryId);
    if (!cat) {
      throw new AppError(ErrorCode.DISCUSSION_CATEGORY_NOT_FOUND, "Category not found", 404);
    }
    return cat;
  }

  private async requireVisibleDiscussion(
    actor: Actor,
    discussionId: string,
    opts: { allowTrashed: boolean },
  ) {
    await this.requireVisibleProject(actor);
    const discussion = await this.repo.findDiscussion(actor.orgId, actor.projectId, discussionId);
    if (!discussion) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    await this.assertPrivateReadable(actor, discussion);
    if (discussion.deletedAt && !opts.allowTrashed) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    if (discussion.deletedAt && !canModerate(actor.role)) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    return discussion;
  }

  private async requireReadableDiscussion(actor: Actor, discussionId: string) {
    return this.requireVisibleDiscussion(actor, discussionId, { allowTrashed: true });
  }

  private async requireEditableDiscussion(actor: Actor, discussionId: string) {
    await this.requireVisibleProject(actor);
    const discussion = await this.repo.findDiscussion(actor.orgId, actor.projectId, discussionId);
    if (!discussion) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    await this.assertPrivateReadable(actor, discussion);
    if (discussion.deletedAt) {
      throw new AppError(ErrorCode.DISCUSSION_TRASHED, "Discussion is in trash", 409);
    }
    return discussion;
  }

  private async requireWritableDiscussion(actor: Actor, discussionId: string) {
    await this.requireVisibleProject(actor);
    const discussion = await this.repo.findDiscussion(actor.orgId, actor.projectId, discussionId);
    if (!discussion) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
    await this.assertPrivateReadable(actor, discussion);
    // Prefer distinct codes for write attempts, including
    // when the caller could otherwise read trashed topics as admin|manager.
    if (discussion.deletedAt) {
      throw new AppError(ErrorCode.DISCUSSION_TRASHED, "Discussion is in trash", 409);
    }
    if (discussion.archivedAt) {
      throw new AppError(ErrorCode.DISCUSSION_ARCHIVED, "Discussion is archived", 409);
    }
    return discussion;
  }

  private requireWrite(role: OrgRole) {
    if (!canWriteDiscussions(role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }

  private requireModerate(role: OrgRole) {
    if (!canModerate(role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }

  private requireTopicMutate(actor: Actor, createdByUserId: string | null) {
    if (createdByUserId === actor.userId || canModerate(actor.role)) {
      return;
    }
    throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
  }

  private async assertPrivateReadable(actor: Actor, discussion: DiscussionRecord) {
    if (discussion.visibility !== "private" || canModerate(actor.role)) {
      return;
    }
    const participant = await this.repo.isParticipant(
      actor.orgId,
      discussion.id,
      actor.userId,
    );
    if (!participant) {
      throw new AppError(ErrorCode.DISCUSSION_NOT_FOUND, "Discussion not found", 404);
    }
  }

  private async resolveParticipantSet(actor: Actor, userIds: string[], creatorId: string | null) {
    const unique = [...new Set(userIds)];
    const withCreator = creatorId ? [...new Set([creatorId, ...unique])] : unique;
    if (withCreator.length > MAX_DISCUSSION_PARTICIPANTS) {
      throw new AppError(
        ErrorCode.DISCUSSION_PARTICIPANT_LIMIT,
        "A private discussion can have at most 50 participants",
        400,
      );
    }
    const toValidate = withCreator.filter((id) => id !== creatorId);
    if (toValidate.length > 0) {
      const eligible = await this.repo.findMentionableUsers(
        actor.orgId,
        actor.projectId,
        toValidate,
      );
      if (eligible.length !== toValidate.length) {
        throw new AppError(
          ErrorCode.DISCUSSION_PARTICIPANT_INVALID,
          "One or more participants are not visible in this project",
          400,
        );
      }
    }
    return withCreator;
  }

  private async privateReaderIds(discussion: DiscussionRecord) {
    const [participants, admins] = await Promise.all([
      this.repo.listEligibleParticipantIds(discussion.orgId, discussion.projectId, discussion.id),
      this.repo.listActiveAdminManagerIds(discussion.orgId),
    ]);
    return new Set([...participants, ...admins]);
  }

  private async subscribersWhoCanRead<T extends { id?: string; userId?: string }>(
    discussion: DiscussionRecord,
    rows: T[],
  ): Promise<T[]> {
    if (discussion.visibility !== "private") {
      return rows;
    }
    const allowed = await this.privateReaderIds(discussion);
    return rows.filter((row) => {
      const id = row.userId ?? row.id;
      return id ? allowed.has(id) : false;
    });
  }

  private async publishPageSync(
    discussion: DiscussionRecord,
    input: {
      orgId: string;
      projectId: string;
      discussionId: string;
      messageId: string;
      authorUserId: string;
      occurredAt: Date;
      parentMessageId?: string;
    },
  ) {
    if (discussion.visibility !== "private") {
      await this.events.discussionMessageAdded(input);
      return;
    }
    const recipientIds = await this.privateReaderIds(discussion);
    for (const recipientUserId of recipientIds) {
      await this.events.discussionMessageAdded({ ...input, recipientUserId });
    }
  }

  private requireMessageMutate(actor: Actor, authorId: string) {
    if (actor.userId === authorId || canModerate(actor.role)) {
      return;
    }
    throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
  }
}
