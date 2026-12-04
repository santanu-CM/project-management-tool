import type { DiscussionReactionType, OrgRole, PrismaClient } from "@prisma/client";
import { Prisma as PrismaNS } from "@prisma/client";
import { writeAuditLog, type AuditWriteInput } from "../../lib/audit.js";
import {
  DiscussionAttachmentLimitError,
  DiscussionAttachmentLinkError,
  DiscussionMessageEmptyError,
  MAX_ATTACHMENTS_PER_MESSAGE,
} from "./discussions.attachments.js";

export type ProjectRef = {
  id: string;
  orgId: string;
  name: string;
};

export type MemberRef = {
  userId: string;
  role: OrgRole;
};

export type UserRef = {
  id: string;
  name: string;
};

export type MentionableUser = {
  id: string;
  name: string;
  email: string;
};

export type DiscussionSubscriberRecord = {
  id: string;
  orgId: string;
  discussionId: string;
  userId: string;
  createdAt: Date;
  user: UserRef;
};

export type CategoryRef = {
  id: string;
  name: string;
  color: string;
  position: number;
};

export type DiscussionCategoryRecord = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  color: string;
  position: number;
  createdAt: Date;
  updatedAt: Date;
};

export type DiscussionLifecycle = "active" | "archived" | "trashed";

export type DiscussionVisibility = "public" | "private";

export const MAX_DISCUSSION_PARTICIPANTS = 50;

export type DiscussionParticipantRecord = {
  id: string;
  orgId: string;
  discussionId: string;
  userId: string;
  createdAt: Date;
  user: UserRef;
};

export type DiscussionRecord = {
  id: string;
  orgId: string;
  projectId: string;
  title: string;
  visibility: DiscussionVisibility;
  categoryId: string | null;
  createdByUserId: string | null;
  archivedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  messageCount: number;
  participantCount: number;
  createdBy: UserRef | null;
  category: CategoryRef | null;
};

export type DiscussionMessageRecord = {
  id: string;
  orgId: string;
  discussionId: string;
  /** Null for top-level messages; set for one-level replies. */
  parentMessageId: string | null;
  authorId: string;
  body: string;
  createdAt: Date;
  updatedAt: Date;
  author: UserRef;
};

export type { DiscussionReactionType };

export type ReactionCountRecord = {
  messageId: string;
  type: DiscussionReactionType;
  count: number;
  reactedByMe: boolean;
};

export type ReactionChangeInput = {
  orgId: string;
  discussionId: string;
  messageId: string;
  userId: string;
  type: DiscussionReactionType;
  audit: AuditWriteInput;
};

export type DiscussionsRepository = {
  findProject(orgId: string, projectId: string): Promise<ProjectRef | null>;
  findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null>;
  findMentionableUsers(
    orgId: string,
    projectId: string,
    userIds: string[],
  ): Promise<MentionableUser[]>;
  findDiscussion(
    orgId: string,
    projectId: string,
    discussionId: string,
  ): Promise<DiscussionRecord | null>;
  listDiscussions(input: {
    orgId: string;
    projectId: string;
    lifecycle: DiscussionLifecycle;
    categoryId?: string;
    uncategorized?: boolean;
    limit: number;
    cursorUpdatedAt?: Date;
    cursorId?: string;
    /** When false, SQL excludes private topics the viewer is not a participant of. */
    includeAllPrivate: boolean;
    viewerUserId: string;
  }): Promise<DiscussionRecord[]>;
  createDiscussion(input: {
    orgId: string;
    projectId: string;
    title: string;
    visibility: DiscussionVisibility;
    categoryId?: string | null;
    createdByUserId: string;
    participantUserIds?: string[];
    audit?: AuditWriteInput;
  }): Promise<DiscussionRecord>;
  updateDiscussion(input: {
    orgId: string;
    projectId: string;
    discussionId: string;
    title?: string;
    categoryId?: string | null;
    visibility?: DiscussionVisibility;
    archivedAt?: Date | null;
    deletedAt?: Date | null;
    /** When true, clear archivedAt (e.g. trash/restore). */
    clearArchivedAt?: boolean;
    /** Full replacement set, used when visibility is or becomes private. */
    participantUserIds?: string[];
    audit?: AuditWriteInput;
  }): Promise<DiscussionRecord | null>;
  listMessages(input: {
    orgId: string;
    discussionId: string;
    /** Null lists top-level messages; an id lists that message's replies. */
    parentMessageId: string | null;
    limit: number;
    cursorCreatedAt?: Date;
    cursorId?: string;
  }): Promise<DiscussionMessageRecord[]>;
  /** Reply count per parent id; parents with no replies are absent from the map. */
  countReplies(
    orgId: string,
    discussionId: string,
    parentMessageIds: string[],
  ): Promise<Map<string, number>>;
  findMessage(
    orgId: string,
    discussionId: string,
    messageId: string,
  ): Promise<DiscussionMessageRecord | null>;
  createMessage(input: {
    orgId: string;
    projectId: string;
    discussionId: string;
    parentMessageId?: string | null;
    authorId: string;
    body: string;
    /** The author's own drafts in this discussion, linked in the same TX. */
    attachmentIds?: string[];
    audit?: AuditWriteInput;
  }): Promise<DiscussionMessageRecord>;
  /**
   * Optionally links the editor's own drafts and removes rows already on
   * this message, in the same TX. Rejects a result with more than
   * MAX_ATTACHMENTS_PER_MESSAGE files or with no text and no files.
   */
  updateMessage(input: {
    orgId: string;
    discussionId: string;
    messageId: string;
    body: string;
    addAttachmentIds?: string[];
    removeAttachmentIds?: string[];
    attachmentOwnerId?: string;
    audit?: AuditWriteInput;
  }): Promise<DiscussionMessageRecord | null>;
  deleteMessage(
    orgId: string,
    discussionId: string,
    messageId: string,
    audit?: AuditWriteInput,
  ): Promise<boolean>;
  /** Per (message, type) counts for the given messages; types with no rows are absent. */
  listReactionCounts(
    orgId: string,
    discussionId: string,
    messageIds: string[],
    viewerUserId: string,
  ): Promise<ReactionCountRecord[]>;
  /** Inserts if absent. True only when a row was created (audit written in the same TX). */
  addReaction(input: ReactionChangeInput): Promise<boolean>;
  /** Deletes if present. True only when a row was removed (audit written in the same TX). */
  removeReaction(input: ReactionChangeInput): Promise<boolean>;
  listCategories(orgId: string, projectId: string): Promise<DiscussionCategoryRecord[]>;
  findCategory(
    orgId: string,
    projectId: string,
    categoryId: string,
  ): Promise<DiscussionCategoryRecord | null>;
  findCategoryByName(
    orgId: string,
    projectId: string,
    name: string,
  ): Promise<DiscussionCategoryRecord | null>;
  nextCategoryPosition(orgId: string, projectId: string): Promise<number>;
  createCategory(input: {
    orgId: string;
    projectId: string;
    name: string;
    color: string;
    position: number;
    audit?: AuditWriteInput;
  }): Promise<DiscussionCategoryRecord>;
  updateCategory(input: {
    orgId: string;
    projectId: string;
    categoryId: string;
    name?: string;
    color?: string;
    position?: number;
    audit?: AuditWriteInput;
  }): Promise<DiscussionCategoryRecord | null>;
  deleteCategory(
    orgId: string,
    projectId: string,
    categoryId: string,
    audit?: AuditWriteInput,
  ): Promise<boolean>;
  ensureSubscriber(input: {
    orgId: string;
    discussionId: string;
    userId: string;
  }): Promise<void>;
  removeSubscriber(input: {
    orgId: string;
    discussionId: string;
    userId: string;
  }): Promise<boolean>;
  isSubscribed(orgId: string, discussionId: string, userId: string): Promise<boolean>;
  /**
   * Active + project-visible subscribers for UI (same eligibility as fan-out /
   * mentions). Historical rows for disabled/non-members remain in DB but are omitted.
   */
  listSubscribers(
    orgId: string,
    projectId: string,
    discussionId: string,
  ): Promise<DiscussionSubscriberRecord[]>;
  /** Active, project-visible subscribers for fan-out (same rule as listSubscribers). */
  findNotifiableSubscribers(
    orgId: string,
    projectId: string,
    discussionId: string,
    excludeUserIds?: string[],
  ): Promise<MentionableUser[]>;
  isParticipant(orgId: string, discussionId: string, userId: string): Promise<boolean>;
  listParticipantUserIds(orgId: string, discussionId: string): Promise<string[]>;
  /** Active + non-deleted + currently project-visible participant user ids. */
  listEligibleParticipantIds(
    orgId: string,
    projectId: string,
    discussionId: string,
  ): Promise<string[]>;
  /** Active, non-deleted org admins and managers (project membership not required). */
  listActiveAdminManagerIds(orgId: string): Promise<string[]>;
  listParticipants(
    orgId: string,
    projectId: string,
    discussionId: string,
  ): Promise<DiscussionParticipantRecord[]>;
  addParticipants(input: {
    orgId: string;
    discussionId: string;
    userIds: string[];
  }): Promise<number>;
  removeParticipant(input: {
    orgId: string;
    discussionId: string;
    userId: string;
  }): Promise<boolean>;
};

const userSelect = { id: true, name: true } as const;
const categoryBriefSelect = { id: true, name: true, color: true, position: true } as const;

function eligibleParticipantWhere(orgId: string, projectId: string) {
  return {
    user: {
      deletedAt: null,
      orgMembers: { some: { orgId, disabledAt: null } },
      projectMemberships: { some: { orgId, projectId } },
    },
  };
}

function discussionSelect(orgId: string, projectId: string) {
  return {
    id: true,
    orgId: true,
    projectId: true,
    title: true,
    visibility: true,
    categoryId: true,
    createdByUserId: true,
    archivedAt: true,
    deletedAt: true,
    createdAt: true,
    updatedAt: true,
    createdBy: { select: userSelect },
    category: { select: categoryBriefSelect },
    _count: {
      select: {
        messages: true,
        participants: { where: eligibleParticipantWhere(orgId, projectId) },
      },
    },
  } as const;
}

const categorySelect = {
  id: true,
  orgId: true,
  projectId: true,
  name: true,
  color: true,
  position: true,
  createdAt: true,
  updatedAt: true,
} as const;

const messageSelect = {
  id: true,
  orgId: true,
  discussionId: true,
  parentMessageId: true,
  authorId: true,
  body: true,
  createdAt: true,
  updatedAt: true,
  author: { select: userSelect },
} as const;

function mapDiscussion(row: {
  id: string;
  orgId: string;
  projectId: string;
  title: string;
  visibility: DiscussionVisibility;
  categoryId: string | null;
  createdByUserId: string | null;
  archivedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: UserRef | null;
  category: CategoryRef | null;
  _count: { messages: number; participants: number };
}): DiscussionRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    title: row.title,
    visibility: row.visibility,
    categoryId: row.categoryId,
    createdByUserId: row.createdByUserId,
    archivedAt: row.archivedAt,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    messageCount: row._count.messages,
    participantCount: row._count.participants,
    createdBy: row.createdBy,
    category: row.category,
  };
}

/** A reply insert whose parent vanished (e.g. deleted concurrently) fails the composite FK. */
export function isDiscussionParentMissing(error: unknown): boolean {
  if (!(error instanceof PrismaNS.PrismaClientKnownRequestError) || error.code !== "P2003") {
    return false;
  }
  const blob = `${error.message} ${JSON.stringify(error.meta ?? {})}`;
  return blob.includes("parent_message_id");
}

/** A reaction insert whose message vanished (e.g. deleted concurrently) fails the composite FK. */
export function isReactionMessageMissing(error: unknown): boolean {
  if (!(error instanceof PrismaNS.PrismaClientKnownRequestError) || error.code !== "P2003") {
    return false;
  }
  const blob = `${error.message} ${JSON.stringify(error.meta ?? {})}`;
  return blob.includes("discussion_message_reactions");
}

function lifecycleWhere(lifecycle: DiscussionLifecycle) {
  if (lifecycle === "active") {
    return { deletedAt: null, archivedAt: null };
  }
  if (lifecycle === "archived") {
    return { deletedAt: null, archivedAt: { not: null } };
  }
  return { deletedAt: { not: null } };
}

export function createPrismaDiscussionsRepository(prisma: PrismaClient): DiscussionsRepository {
  return {
    async findProject(orgId, projectId) {
      return prisma.project.findFirst({
        where: { id: projectId, orgId, deletedAt: null },
        select: { id: true, orgId: true, name: true },
      });
    },
    async findProjectMember(orgId, projectId, userId) {
      return prisma.projectMember.findFirst({
        where: { orgId, projectId, userId },
        select: { userId: true, role: true },
      });
    },
    async findMentionableUsers(orgId, projectId, userIds) {
      if (userIds.length === 0) {
        return [];
      }
      const rows = await prisma.user.findMany({
        where: {
          id: { in: userIds },
          deletedAt: null,
          orgMembers: { some: { orgId, disabledAt: null } },
          projectMemberships: { some: { orgId, projectId } },
        },
        select: { id: true, name: true, email: true },
      });
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
      }));
    },

    async findDiscussion(orgId, projectId, discussionId) {
      const row = await prisma.discussion.findFirst({
        where: { id: discussionId, orgId, projectId },
        select: discussionSelect(orgId, projectId),
      });
      return row ? mapDiscussion(row) : null;
    },

    async listDiscussions(input) {
      const visibilityFilter = input.includeAllPrivate
        ? {}
        : {
            OR: [
              { visibility: "public" as const },
              { participants: { some: { userId: input.viewerUserId } } },
            ],
          };
      const cursorFilter =
        input.cursorUpdatedAt && input.cursorId
          ? {
              OR: [
                { updatedAt: { lt: input.cursorUpdatedAt } },
                {
                  updatedAt: input.cursorUpdatedAt,
                  id: { lt: input.cursorId },
                },
              ],
            }
          : {};
      const rows = await prisma.discussion.findMany({
        where: {
          orgId: input.orgId,
          projectId: input.projectId,
          ...lifecycleWhere(input.lifecycle),
          ...(input.uncategorized
            ? { categoryId: null }
            : input.categoryId
              ? { categoryId: input.categoryId }
              : {}),
          AND: [visibilityFilter, cursorFilter],
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: input.limit,
        select: discussionSelect(input.orgId, input.projectId),
      });
      return rows.map(mapDiscussion);
    },

    async createDiscussion(input) {
      return prisma.$transaction(async (tx) => {
        const now = new Date();
        const created = await tx.discussion.create({
          data: {
            orgId: input.orgId,
            projectId: input.projectId,
            title: input.title,
            visibility: input.visibility,
            categoryId: input.categoryId ?? null,
            createdByUserId: input.createdByUserId,
            updatedAt: now,
          },
          select: { id: true },
        });
        if (input.visibility === "private" && input.participantUserIds && input.participantUserIds.length > 0) {
          await tx.discussionParticipant.createMany({
            data: input.participantUserIds.map((userId) => ({
              orgId: input.orgId,
              discussionId: created.id,
              userId,
            })),
            skipDuplicates: true,
          });
        }
        // Creator auto-subscribe (idempotent).
        await tx.discussionSubscriber.createMany({
          data: [
            {
              orgId: input.orgId,
              discussionId: created.id,
              userId: input.createdByUserId,
            },
          ],
          skipDuplicates: true,
        });
        if (input.audit) {
          await writeAuditLog(tx, {
            ...input.audit,
            resourceId: created.id,
            metadata: { ...(input.audit.metadata ?? {}), discussionId: created.id },
          });
        }
        const row = await tx.discussion.findUniqueOrThrow({
          where: { id: created.id },
          select: discussionSelect(input.orgId, input.projectId),
        });
        return mapDiscussion(row);
      });
    },

    async updateDiscussion(input) {
      const existing = await prisma.discussion.findFirst({
        where: {
          id: input.discussionId,
          orgId: input.orgId,
          projectId: input.projectId,
        },
        select: { id: true, updatedAt: true },
      });
      if (!existing) {
        return null;
      }
      return prisma.$transaction(async (tx) => {
        // Preserve updatedAt (last new message): never let Prisma auto-bump.
        await tx.discussion.update({
          where: { id: input.discussionId },
          data: {
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
            ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
            ...(input.archivedAt !== undefined ? { archivedAt: input.archivedAt } : {}),
            ...(input.clearArchivedAt ? { archivedAt: null } : {}),
            ...(input.deletedAt !== undefined ? { deletedAt: input.deletedAt } : {}),
            updatedAt: existing.updatedAt,
          },
        });
        if (input.participantUserIds) {
          const keep = new Set(input.participantUserIds);
          await tx.discussionParticipant.deleteMany({
            where: {
              orgId: input.orgId,
              discussionId: input.discussionId,
              userId: { notIn: [...keep] },
            },
          });
          if (keep.size > 0) {
            await tx.discussionParticipant.createMany({
              data: [...keep].map((userId) => ({
                orgId: input.orgId,
                discussionId: input.discussionId,
                userId,
              })),
              skipDuplicates: true,
            });
          }
        }
        if (input.audit) {
          await writeAuditLog(tx, input.audit);
        }
        const row = await tx.discussion.findUniqueOrThrow({
          where: { id: input.discussionId },
          select: discussionSelect(input.orgId, input.projectId),
        });
        return mapDiscussion(row);
      });
    },

    async listMessages(input) {
      return prisma.discussionMessage.findMany({
        where: {
          orgId: input.orgId,
          discussionId: input.discussionId,
          parentMessageId: input.parentMessageId,
          ...(input.cursorCreatedAt && input.cursorId
            ? {
                OR: [
                  { createdAt: { lt: input.cursorCreatedAt } },
                  {
                    createdAt: input.cursorCreatedAt,
                    id: { lt: input.cursorId },
                  },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: input.limit,
        select: messageSelect,
      });
    },

    async countReplies(orgId, discussionId, parentMessageIds) {
      if (parentMessageIds.length === 0) {
        return new Map();
      }
      const rows = await prisma.discussionMessage.groupBy({
        by: ["parentMessageId"],
        where: { orgId, discussionId, parentMessageId: { in: parentMessageIds } },
        _count: { _all: true },
      });
      const counts = new Map<string, number>();
      for (const row of rows) {
        if (row.parentMessageId) counts.set(row.parentMessageId, row._count._all);
      }
      return counts;
    },

    async findMessage(orgId, discussionId, messageId) {
      return prisma.discussionMessage.findFirst({
        where: { id: messageId, orgId, discussionId },
        select: messageSelect,
      });
    },

    async createMessage(input) {
      return prisma.$transaction(async (tx) => {
        const message = await tx.discussionMessage.create({
          data: {
            orgId: input.orgId,
            discussionId: input.discussionId,
            parentMessageId: input.parentMessageId ?? null,
            authorId: input.authorId,
            body: input.body,
          },
          select: { id: true },
        });
        const attachmentIds = [...new Set(input.attachmentIds ?? [])];
        if (attachmentIds.length > 0) {
          const linked = await tx.discussionMessageAttachment.updateMany({
            where: {
              id: { in: attachmentIds },
              orgId: input.orgId,
              discussionId: input.discussionId,
              uploadedByUserId: input.authorId,
              messageId: null,
            },
            data: { messageId: message.id },
          });
          if (linked.count !== attachmentIds.length) {
            throw new DiscussionAttachmentLinkError();
          }
        }
        if (input.body.trim() === "" && attachmentIds.length === 0) {
          throw new DiscussionMessageEmptyError();
        }
        await tx.discussion.update({
          where: { id: input.discussionId },
          data: { updatedAt: new Date() },
        });
        // First-message author (and any poster) auto-subscribe - idempotent.
        await tx.discussionSubscriber.createMany({
          data: [
            {
              orgId: input.orgId,
              discussionId: input.discussionId,
              userId: input.authorId,
            },
          ],
          skipDuplicates: true,
        });
        if (input.audit) {
          await writeAuditLog(tx, {
            ...input.audit,
            resourceId: message.id,
            metadata: {
              ...(input.audit.metadata ?? {}),
              discussionId: input.discussionId,
              messageId: message.id,
            },
          });
        }
        return tx.discussionMessage.findUniqueOrThrow({
          where: { id: message.id },
          select: messageSelect,
        });
      });
    },

    async updateMessage(input) {
      const existing = await prisma.discussionMessage.findFirst({
        where: { id: input.messageId, orgId: input.orgId, discussionId: input.discussionId },
        select: { id: true },
      });
      if (!existing) {
        return null;
      }
      return prisma.$transaction(async (tx) => {
        // Serialize with attachment removals on the same message (empty check below).
        await tx.$queryRaw`
          SELECT id FROM discussion_messages
          WHERE id = ${input.messageId}::uuid AND org_id = ${input.orgId}::uuid
          FOR UPDATE`;
        await tx.discussionMessage.update({
          where: { id: input.messageId },
          data: { body: input.body },
        });
        const addIds = [...new Set(input.addAttachmentIds ?? [])];
        const removeIds = [...new Set(input.removeAttachmentIds ?? [])];
        if (removeIds.length > 0) {
          const removed = await tx.discussionMessageAttachment.deleteMany({
            where: {
              id: { in: removeIds },
              orgId: input.orgId,
              discussionId: input.discussionId,
              messageId: input.messageId,
            },
          });
          if (removed.count !== removeIds.length) {
            throw new DiscussionAttachmentLinkError();
          }
        }
        if (addIds.length > 0) {
          if (!input.attachmentOwnerId) {
            throw new DiscussionAttachmentLinkError();
          }
          const linked = await tx.discussionMessageAttachment.updateMany({
            where: {
              id: { in: addIds },
              orgId: input.orgId,
              discussionId: input.discussionId,
              uploadedByUserId: input.attachmentOwnerId,
              messageId: null,
            },
            data: { messageId: input.messageId },
          });
          if (linked.count !== addIds.length) {
            throw new DiscussionAttachmentLinkError();
          }
        }
        const remaining = await tx.discussionMessageAttachment.count({
          where: { orgId: input.orgId, messageId: input.messageId },
        });
        if (remaining > MAX_ATTACHMENTS_PER_MESSAGE) {
          throw new DiscussionAttachmentLimitError();
        }
        if (input.body.trim() === "" && remaining === 0) {
          throw new DiscussionMessageEmptyError();
        }
        if (input.audit) {
          await writeAuditLog(tx, input.audit);
        }
        return tx.discussionMessage.findUniqueOrThrow({
          where: { id: input.messageId },
          select: messageSelect,
        });
      });
    },

    async deleteMessage(orgId, discussionId, messageId, audit) {
      const existing = await prisma.discussionMessage.findFirst({
        where: { id: messageId, orgId, discussionId },
        select: { id: true },
      });
      if (!existing) {
        return false;
      }
      await prisma.$transaction(async (tx) => {
        await tx.discussionMessage.delete({ where: { id: messageId } });
        if (audit) {
          await writeAuditLog(tx, audit);
        }
      });
      return true;
    },

    async listReactionCounts(orgId, discussionId, messageIds, viewerUserId) {
      if (messageIds.length === 0) {
        return [];
      }
      const where = { orgId, discussionId, messageId: { in: messageIds } };
      const [groups, mine] = await Promise.all([
        prisma.discussionMessageReaction.groupBy({
          by: ["messageId", "type"],
          where,
          _count: { _all: true },
        }),
        prisma.discussionMessageReaction.findMany({
          where: { ...where, userId: viewerUserId },
          select: { messageId: true, type: true },
        }),
      ]);
      const mineKeys = new Set(mine.map((row) => `${row.messageId}|${row.type}`));
      return groups.map((row) => ({
        messageId: row.messageId,
        type: row.type,
        count: row._count._all,
        reactedByMe: mineKeys.has(`${row.messageId}|${row.type}`),
      }));
    },

    async addReaction(input) {
      return prisma.$transaction(async (tx) => {
        const result = await tx.discussionMessageReaction.createMany({
          data: [
            {
              orgId: input.orgId,
              discussionId: input.discussionId,
              messageId: input.messageId,
              userId: input.userId,
              type: input.type,
            },
          ],
          skipDuplicates: true,
        });
        if (result.count === 0) {
          return false;
        }
        await writeAuditLog(tx, input.audit);
        return true;
      });
    },

    async removeReaction(input) {
      return prisma.$transaction(async (tx) => {
        const result = await tx.discussionMessageReaction.deleteMany({
          where: {
            orgId: input.orgId,
            discussionId: input.discussionId,
            messageId: input.messageId,
            userId: input.userId,
            type: input.type,
          },
        });
        if (result.count === 0) {
          return false;
        }
        await writeAuditLog(tx, input.audit);
        return true;
      });
    },

    async listCategories(orgId, projectId) {
      return prisma.discussionCategory.findMany({
        where: { orgId, projectId },
        orderBy: [{ position: "asc" }, { name: "asc" }],
        select: categorySelect,
      });
    },

    async findCategory(orgId, projectId, categoryId) {
      return prisma.discussionCategory.findFirst({
        where: { id: categoryId, orgId, projectId },
        select: categorySelect,
      });
    },

    async findCategoryByName(orgId, projectId, name) {
      return prisma.discussionCategory.findFirst({
        where: { orgId, projectId, name },
        select: categorySelect,
      });
    },

    async nextCategoryPosition(orgId, projectId) {
      const max = await prisma.discussionCategory.aggregate({
        where: { orgId, projectId },
        _max: { position: true },
      });
      return (max._max.position ?? -1) + 1;
    },

    async createCategory(input) {
      return prisma.$transaction(async (tx) => {
        const created = await tx.discussionCategory.create({
          data: {
            orgId: input.orgId,
            projectId: input.projectId,
            name: input.name,
            color: input.color,
            position: input.position,
          },
          select: categorySelect,
        });
        if (input.audit) {
          await writeAuditLog(tx, {
            ...input.audit,
            resourceId: created.id,
            metadata: { ...(input.audit.metadata ?? {}), categoryId: created.id },
          });
        }
        return created;
      });
    },

    async updateCategory(input) {
      const existing = await prisma.discussionCategory.findFirst({
        where: { id: input.categoryId, orgId: input.orgId, projectId: input.projectId },
        select: { id: true },
      });
      if (!existing) {
        return null;
      }
      return prisma.$transaction(async (tx) => {
        const updated = await tx.discussionCategory.update({
          where: { id: input.categoryId },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.color !== undefined ? { color: input.color } : {}),
            ...(input.position !== undefined ? { position: input.position } : {}),
          },
          select: categorySelect,
        });
        if (input.audit) {
          await writeAuditLog(tx, input.audit);
        }
        return updated;
      });
    },

    async deleteCategory(orgId, projectId, categoryId, audit) {
      const existing = await prisma.discussionCategory.findFirst({
        where: { id: categoryId, orgId, projectId },
        select: { id: true },
      });
      if (!existing) {
        return false;
      }
      await prisma.$transaction(async (tx) => {
        // Explicit null: composite FK (category_id, org_id) cannot ON DELETE SET NULL
        // because org_id is NOT NULL on discussions.
        await tx.discussion.updateMany({
          where: { orgId, projectId, categoryId },
          data: { categoryId: null },
        });
        await tx.discussionCategory.delete({ where: { id: categoryId } });
        if (audit) {
          await writeAuditLog(tx, audit);
        }
      });
      return true;
    },

    async ensureSubscriber(input) {
      await prisma.discussionSubscriber.createMany({
        data: [
          {
            orgId: input.orgId,
            discussionId: input.discussionId,
            userId: input.userId,
          },
        ],
        skipDuplicates: true,
      });
    },

    async removeSubscriber(input) {
      const result = await prisma.discussionSubscriber.deleteMany({
        where: {
          orgId: input.orgId,
          discussionId: input.discussionId,
          userId: input.userId,
        },
      });
      return result.count > 0;
    },

    async isSubscribed(orgId, discussionId, userId) {
      const row = await prisma.discussionSubscriber.findFirst({
        where: { orgId, discussionId, userId },
        select: { id: true },
      });
      return Boolean(row);
    },

    async listSubscribers(orgId, projectId, discussionId) {
      // Same active + project-visible rule as findNotifiableSubscribers / mentions.
      // Do not delete historical rows when membership/visibility changes.
      const rows = await prisma.discussionSubscriber.findMany({
        where: {
          orgId,
          discussionId,
          user: {
            deletedAt: null,
            orgMembers: { some: { orgId, disabledAt: null } },
            projectMemberships: { some: { orgId, projectId } },
          },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          orgId: true,
          discussionId: true,
          userId: true,
          createdAt: true,
          user: { select: userSelect },
        },
      });
      return rows;
    },

    async findNotifiableSubscribers(orgId, projectId, discussionId, excludeUserIds = []) {
      const exclude = new Set(excludeUserIds);
      const rows = await prisma.discussionSubscriber.findMany({
        where: {
          orgId,
          discussionId,
          ...(exclude.size > 0 ? { userId: { notIn: [...exclude] } } : {}),
          user: {
            deletedAt: null,
            orgMembers: { some: { orgId, disabledAt: null } },
            projectMemberships: { some: { orgId, projectId } },
          },
        },
        select: {
          user: {
            select: { id: true, name: true, email: true },
          },
        },
      });
      return rows.map((row) => ({
        id: row.user.id,
        name: row.user.name,
        email: row.user.email,
      }));
    },

    async isParticipant(orgId, discussionId, userId) {
      const row = await prisma.discussionParticipant.findFirst({
        where: { orgId, discussionId, userId },
        select: { id: true },
      });
      return Boolean(row);
    },

    async listParticipantUserIds(orgId, discussionId) {
      const rows = await prisma.discussionParticipant.findMany({
        where: { orgId, discussionId },
        select: { userId: true },
      });
      return rows.map((row) => row.userId);
    },

    async listEligibleParticipantIds(orgId, projectId, discussionId) {
      const rows = await prisma.discussionParticipant.findMany({
        where: {
          orgId,
          discussionId,
          ...eligibleParticipantWhere(orgId, projectId),
        },
        select: { userId: true },
      });
      return rows.map((row) => row.userId);
    },

    async listActiveAdminManagerIds(orgId) {
      const rows = await prisma.orgMember.findMany({
        where: {
          orgId,
          disabledAt: null,
          role: { in: ["admin", "manager"] },
          user: { deletedAt: null },
        },
        select: { userId: true },
      });
      return rows.map((row) => row.userId);
    },

    async listParticipants(orgId, projectId, discussionId) {
      return prisma.discussionParticipant.findMany({
        where: {
          orgId,
          discussionId,
          ...eligibleParticipantWhere(orgId, projectId),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          orgId: true,
          discussionId: true,
          userId: true,
          createdAt: true,
          user: { select: userSelect },
        },
      });
    },

    async addParticipants(input) {
      const result = await prisma.discussionParticipant.createMany({
        data: input.userIds.map((userId) => ({
          orgId: input.orgId,
          discussionId: input.discussionId,
          userId,
        })),
        skipDuplicates: true,
      });
      return result.count;
    },

    async removeParticipant(input) {
      const result = await prisma.discussionParticipant.deleteMany({
        where: {
          orgId: input.orgId,
          discussionId: input.discussionId,
          userId: input.userId,
        },
      });
      return result.count > 0;
    },
  };
}
