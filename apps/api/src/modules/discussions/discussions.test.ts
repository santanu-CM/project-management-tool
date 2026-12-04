import { describe, expect, it } from "vitest";
import type { OrgRole } from "@prisma/client";
import { Prisma as PrismaNS } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import { AuditAction, createMemoryAudits, type AuditWriteInput } from "../../lib/audit.js";
import {
  noopDiscussionEventPublisher,
  type DiscussionEventPublisher,
} from "./discussions.events.js";
import type {
  DiscussionCategoryRecord,
  DiscussionLifecycle,
  DiscussionMessageRecord,
  DiscussionReactionType,
  DiscussionRecord,
  DiscussionsRepository,
  MemberRef,
  MentionableUser,
  ProjectRef,
  ReactionChangeInput,
  ReactionCountRecord,
  UserRef,
} from "./discussions.repository.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import { DISCUSSION_REACTION_TYPES, reactionParamsSchema } from "./discussions.schemas.js";
import { DiscussionsService } from "./discussions.service.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const CLIENT = "00000000-0000-4000-8000-000000000006";
const OTHER = "00000000-0000-4000-8000-000000000007";
const NOW = new Date("2026-09-25T12:00:00.000Z");

const users: Record<string, UserRef> = {
  [ADMIN]: { id: ADMIN, name: "Admin" },
  [MEMBER]: { id: MEMBER, name: "Member" },
  [CLIENT]: { id: CLIENT, name: "Client" },
  [OTHER]: { id: OTHER, name: "Other" },
};

const emails: Record<string, string> = {
  [ADMIN]: "admin@example.com",
  [MEMBER]: "member@example.com",
  [CLIENT]: "client@example.com",
  [OTHER]: "other@example.com",
};

class RecordingPublisher implements DiscussionEventPublisher {
  added: Parameters<DiscussionEventPublisher["discussionMessageAdded"]>[0][] = [];
  notified: Parameters<DiscussionEventPublisher["discussionNotify"]>[0][] = [];
  async discussionMessageAdded(
    input: Parameters<DiscussionEventPublisher["discussionMessageAdded"]>[0],
  ) {
    this.added.push(input);
  }
  async discussionNotify(input: Parameters<DiscussionEventPublisher["discussionNotify"]>[0]) {
    this.notified.push(input);
  }
}

class FakeRepo implements DiscussionsRepository {
  projects: ProjectRef[] = [{ id: PROJECT, orgId: ORG, name: "Demo Project" }];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [
    { orgId: ORG, projectId: PROJECT, userId: ADMIN, role: "admin" },
    { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" },
    { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" },
  ];
  mentionable = new Set([ADMIN, MEMBER, CLIENT]);
  disabledUsers = new Set<string>();
  deletedUsers = new Set<string>();
  orgMembers: { orgId: string; userId: string; role: OrgRole; disabled: boolean }[] = [
    { orgId: ORG, userId: ADMIN, role: "admin", disabled: false },
    { orgId: ORG, userId: MEMBER, role: "member", disabled: false },
    { orgId: ORG, userId: CLIENT, role: "client", disabled: false },
  ];
  participants: { id: string; orgId: string; discussionId: string; userId: string; createdAt: Date }[] =
    [];
  discussions: DiscussionRecord[] = [];
  messages: DiscussionMessageRecord[] = [];
  categories: DiscussionCategoryRecord[] = [];
  subscribers: { id: string; orgId: string; discussionId: string; userId: string; createdAt: Date }[] =
    [];
  reactions: {
    orgId: string;
    discussionId: string;
    messageId: string;
    userId: string;
    type: DiscussionReactionType;
  }[] = [];
  seq = 0;
  audits = createMemoryAudits();
  failCreateMessage = false;
  findNotifiableCalls = 0;

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
    const row = this.projectMembers.find(
      (m) => m.orgId === orgId && m.projectId === projectId && m.userId === userId,
    );
    return row ? ({ userId: row.userId, role: row.role } satisfies MemberRef) : null;
  }
  async findMentionableUsers(
    orgId: string,
    projectId: string,
    userIds: string[],
  ): Promise<MentionableUser[]> {
    return userIds
      .filter(
        (id) =>
          this.mentionable.has(id) && !this.disabledUsers.has(id) && !this.deletedUsers.has(id),
      )
      .filter((id) =>
        this.projectMembers.some(
          (m) => m.orgId === orgId && m.projectId === projectId && m.userId === id,
        ),
      )
      .map((id) => ({
        id,
        name: users[id]?.name ?? "User",
        email: emails[id] ?? `${id}@example.com`,
      }));
  }
  private eligible(orgId: string, projectId: string, userId: string) {
    if (this.deletedUsers.has(userId) || this.disabledUsers.has(userId)) return false;
    return this.projectMembers.some(
      (m) => m.orgId === orgId && m.projectId === projectId && m.userId === userId,
    );
  }
  private decorate(row: DiscussionRecord): DiscussionRecord {
    return {
      ...row,
      visibility: row.visibility ?? "public",
      participantCount: this.participants.filter(
        (p) =>
          p.discussionId === row.id &&
          p.orgId === row.orgId &&
          this.eligible(row.orgId, row.projectId, p.userId),
      ).length,
    };
  }
  async findDiscussion(orgId: string, projectId: string, discussionId: string) {
    const row =
      this.discussions.find(
        (item) => item.id === discussionId && item.orgId === orgId && item.projectId === projectId,
      ) ?? null;
    return row ? this.decorate(row) : null;
  }
  async listDiscussions(input: {
    orgId: string;
    projectId: string;
    lifecycle: DiscussionLifecycle;
    categoryId?: string;
    uncategorized?: boolean;
    limit: number;
    cursorUpdatedAt?: Date;
    cursorId?: string;
    includeAllPrivate: boolean;
    viewerUserId: string;
  }) {
    let rows = this.discussions.filter(
      (row) => row.orgId === input.orgId && row.projectId === input.projectId,
    );
    if (input.lifecycle === "active") {
      rows = rows.filter((row) => !row.deletedAt && !row.archivedAt);
    } else if (input.lifecycle === "archived") {
      rows = rows.filter((row) => !row.deletedAt && row.archivedAt);
    } else {
      rows = rows.filter((row) => row.deletedAt);
    }
    if (input.uncategorized) {
      rows = rows.filter((row) => row.categoryId === null);
    } else if (input.categoryId) {
      rows = rows.filter((row) => row.categoryId === input.categoryId);
    }
    if (!input.includeAllPrivate) {
      rows = rows.filter(
        (row) =>
          row.visibility !== "private" ||
          this.participants.some(
            (p) => p.discussionId === row.id && p.userId === input.viewerUserId,
          ),
      );
    }
    rows.sort(
      (a, b) =>
        b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
    );
    if (input.cursorUpdatedAt && input.cursorId) {
      rows = rows.filter(
        (row) =>
          row.updatedAt.getTime() < input.cursorUpdatedAt!.getTime() ||
          (row.updatedAt.getTime() === input.cursorUpdatedAt!.getTime() &&
            row.id < input.cursorId!),
      );
    }
    return rows.slice(0, input.limit).map((row) => ({
      ...this.decorate(row),
      messageCount: this.messages.filter((m) => m.discussionId === row.id).length,
      category: row.categoryId
        ? (() => {
            const c = this.categories.find((x) => x.id === row.categoryId);
            return c
              ? { id: c.id, name: c.name, color: c.color, position: c.position }
              : null;
          })()
        : null,
    }));
  }
  async createDiscussion(input: {
    orgId: string;
    projectId: string;
    title: string;
    visibility?: DiscussionRecord["visibility"];
    categoryId?: string | null;
    createdByUserId: string;
    participantUserIds?: string[];
    audit?: AuditWriteInput;
  }) {
    const row: DiscussionRecord = {
      id: `00000000-0000-4000-8000-0000000002${String(++this.seq).padStart(2, "0")}`,
      orgId: input.orgId,
      projectId: input.projectId,
      title: input.title,
      visibility: input.visibility ?? "public",
      categoryId: input.categoryId ?? null,
      createdByUserId: input.createdByUserId,
      archivedAt: null,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      messageCount: 0,
      participantCount: 0,
      createdBy: users[input.createdByUserId] ?? null,
      category: null,
    };
    this.discussions.push(row);
    if (row.visibility === "private") {
      for (const userId of input.participantUserIds ?? []) {
        this.participants.push({
          id: `part-${row.id}-${userId}`,
          orgId: input.orgId,
          discussionId: row.id,
          userId,
          createdAt: NOW,
        });
      }
    }
    await this.ensureSubscriber({
      orgId: input.orgId,
      discussionId: row.id,
      userId: input.createdByUserId,
    });
    if (input.audit) {
      await this.audits.write({
        ...input.audit,
        resourceId: row.id,
        metadata: { ...(input.audit.metadata ?? {}), discussionId: row.id },
      });
    }
    return this.decorate(row);
  }
  async updateDiscussion(input: {
    orgId: string;
    projectId: string;
    discussionId: string;
    title?: string;
    categoryId?: string | null;
    visibility?: DiscussionRecord["visibility"];
    archivedAt?: Date | null;
    deletedAt?: Date | null;
    clearArchivedAt?: boolean;
    participantUserIds?: string[];
    audit?: AuditWriteInput;
  }) {
    const stored = this.discussions.find(
      (item) =>
        item.id === input.discussionId &&
        item.orgId === input.orgId &&
        item.projectId === input.projectId,
    );
    if (!stored) return null;
    const preservedUpdatedAt = stored.updatedAt;
    if (input.title !== undefined) stored.title = input.title;
    if (input.categoryId !== undefined) stored.categoryId = input.categoryId;
    if (input.visibility !== undefined) stored.visibility = input.visibility;
    if (input.archivedAt !== undefined) stored.archivedAt = input.archivedAt;
    if (input.clearArchivedAt) stored.archivedAt = null;
    if (input.deletedAt !== undefined) stored.deletedAt = input.deletedAt;
    stored.updatedAt = preservedUpdatedAt;
    if (input.participantUserIds) {
      const keep = new Set(input.participantUserIds);
      this.participants = this.participants.filter(
        (p) => p.discussionId !== input.discussionId || keep.has(p.userId),
      );
      for (const userId of keep) {
        if (
          !this.participants.some(
            (p) => p.discussionId === input.discussionId && p.userId === userId,
          )
        ) {
          this.participants.push({
            id: `part-${input.discussionId}-${userId}`,
            orgId: input.orgId,
            discussionId: input.discussionId,
            userId,
            createdAt: NOW,
          });
        }
      }
    }
    if (input.audit) await this.audits.write(input.audit);
    return this.decorate(stored);
  }
  async listMessages(input: {
    orgId: string;
    discussionId: string;
    parentMessageId: string | null;
    limit: number;
    cursorCreatedAt?: Date;
    cursorId?: string;
  }) {
    let rows = this.messages
      .filter(
        (row) =>
          row.orgId === input.orgId &&
          row.discussionId === input.discussionId &&
          row.parentMessageId === input.parentMessageId,
      )
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
      );
    if (input.cursorCreatedAt && input.cursorId) {
      rows = rows.filter(
        (row) =>
          row.createdAt.getTime() < input.cursorCreatedAt!.getTime() ||
          (row.createdAt.getTime() === input.cursorCreatedAt!.getTime() &&
            row.id < input.cursorId!),
      );
    }
    return rows.slice(0, input.limit);
  }
  async countReplies(orgId: string, discussionId: string, parentMessageIds: string[]) {
    const counts = new Map<string, number>();
    for (const row of this.messages) {
      if (
        row.orgId === orgId &&
        row.discussionId === discussionId &&
        row.parentMessageId &&
        parentMessageIds.includes(row.parentMessageId)
      ) {
        counts.set(row.parentMessageId, (counts.get(row.parentMessageId) ?? 0) + 1);
      }
    }
    return counts;
  }
  async findMessage(orgId: string, discussionId: string, messageId: string) {
    return (
      this.messages.find(
        (row) => row.id === messageId && row.orgId === orgId && row.discussionId === discussionId,
      ) ?? null
    );
  }
  async createMessage(input: {
    orgId: string;
    projectId: string;
    discussionId: string;
    parentMessageId?: string | null;
    authorId: string;
    body: string;
    audit?: AuditWriteInput;
  }) {
    if (this.failCreateMessage) {
      throw new Error("db_write_failed");
    }
    if (
      input.parentMessageId &&
      !this.messages.some(
        (m) =>
          m.id === input.parentMessageId &&
          m.discussionId === input.discussionId &&
          m.orgId === input.orgId,
      )
    ) {
      // Mirrors the composite FK failure (Prisma P2003) on a vanished parent.
      throw new PrismaNS.PrismaClientKnownRequestError(
        "Foreign key constraint violated on the constraint: `discussion_messages_parent_message_id_discussion_id_org_id_fkey`",
        { code: "P2003", clientVersion: "test" },
      );
    }
    const createdAt = new Date(NOW.getTime() + this.seq * 1000);
    const row: DiscussionMessageRecord = {
      id: `00000000-0000-4000-8000-0000000003${String(++this.seq).padStart(2, "0")}`,
      orgId: input.orgId,
      discussionId: input.discussionId,
      parentMessageId: input.parentMessageId ?? null,
      authorId: input.authorId,
      body: input.body,
      createdAt,
      updatedAt: createdAt,
      author: users[input.authorId] ?? { id: input.authorId, name: "Unknown" },
    };
    this.messages.push(row);
    const topic = this.discussions.find((d) => d.id === input.discussionId);
    if (topic) {
      topic.updatedAt = createdAt;
      topic.messageCount += 1;
    }
    await this.ensureSubscriber({
      orgId: input.orgId,
      discussionId: input.discussionId,
      userId: input.authorId,
    });
    if (input.audit) {
      await this.audits.write({
        ...input.audit,
        resourceId: row.id,
        metadata: {
          ...(input.audit.metadata ?? {}),
          discussionId: input.discussionId,
          messageId: row.id,
        },
      });
    }
    return row;
  }
  async updateMessage(input: {
    orgId: string;
    discussionId: string;
    messageId: string;
    body: string;
    audit?: AuditWriteInput;
  }) {
    const row = await this.findMessage(input.orgId, input.discussionId, input.messageId);
    if (!row) return null;
    row.body = input.body;
    row.updatedAt = new Date(NOW.getTime() + 60_000);
    if (input.audit) await this.audits.write(input.audit);
    return row;
  }
  async deleteMessage(
    orgId: string,
    discussionId: string,
    messageId: string,
    audit?: AuditWriteInput,
  ) {
    const idx = this.messages.findIndex(
      (row) => row.id === messageId && row.orgId === orgId && row.discussionId === discussionId,
    );
    if (idx < 0) return false;
    const before = this.messages.length;
    // Mirrors ON DELETE CASCADE from the parent row to its replies.
    this.messages = this.messages.filter(
      (row) => row.id !== messageId && row.parentMessageId !== messageId,
    );
    // Mirrors ON DELETE CASCADE from any removed message to its reactions.
    const remaining = new Set(this.messages.map((row) => row.id));
    this.reactions = this.reactions.filter((row) => remaining.has(row.messageId));
    const topic = this.discussions.find((d) => d.id === discussionId);
    if (topic) topic.messageCount = Math.max(0, topic.messageCount - (before - this.messages.length));
    if (audit) await this.audits.write(audit);
    return true;
  }
  async listReactionCounts(
    orgId: string,
    discussionId: string,
    messageIds: string[],
    viewerUserId: string,
  ) {
    const counts = new Map<string, ReactionCountRecord>();
    for (const row of this.reactions) {
      if (
        row.orgId !== orgId ||
        row.discussionId !== discussionId ||
        !messageIds.includes(row.messageId)
      ) {
        continue;
      }
      const key = `${row.messageId}|${row.type}`;
      const current = counts.get(key) ?? {
        messageId: row.messageId,
        type: row.type,
        count: 0,
        reactedByMe: false,
      };
      current.count += 1;
      if (row.userId === viewerUserId) current.reactedByMe = true;
      counts.set(key, current);
    }
    return [...counts.values()];
  }
  private sameReaction(input: ReactionChangeInput) {
    return (row: FakeRepo["reactions"][number]) =>
      row.orgId === input.orgId &&
      row.discussionId === input.discussionId &&
      row.messageId === input.messageId &&
      row.userId === input.userId &&
      row.type === input.type;
  }
  async addReaction(input: ReactionChangeInput) {
    if (
      !this.messages.some(
        (m) =>
          m.id === input.messageId &&
          m.discussionId === input.discussionId &&
          m.orgId === input.orgId,
      )
    ) {
      // Mirrors the composite FK failure (Prisma P2003) on a vanished message.
      throw new PrismaNS.PrismaClientKnownRequestError(
        "Foreign key constraint violated on the constraint: `discussion_message_reactions_message_id_discussion_id_org__fkey`",
        { code: "P2003", clientVersion: "test" },
      );
    }
    if (this.reactions.some(this.sameReaction(input))) return false;
    this.reactions.push({
      orgId: input.orgId,
      discussionId: input.discussionId,
      messageId: input.messageId,
      userId: input.userId,
      type: input.type,
    });
    await this.audits.write(input.audit);
    return true;
  }
  async removeReaction(input: ReactionChangeInput) {
    const before = this.reactions.length;
    const match = this.sameReaction(input);
    this.reactions = this.reactions.filter((row) => !match(row));
    if (this.reactions.length === before) return false;
    await this.audits.write(input.audit);
    return true;
  }
  async listCategories(orgId: string, projectId: string) {
    return this.categories
      .filter((c) => c.orgId === orgId && c.projectId === projectId)
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  }
  async findCategory(orgId: string, projectId: string, categoryId: string) {
    return (
      this.categories.find(
        (c) => c.id === categoryId && c.orgId === orgId && c.projectId === projectId,
      ) ?? null
    );
  }
  async findCategoryByName(orgId: string, projectId: string, name: string) {
    return (
      this.categories.find(
        (c) => c.orgId === orgId && c.projectId === projectId && c.name === name,
      ) ?? null
    );
  }
  async nextCategoryPosition(orgId: string, projectId: string) {
    const max = this.categories
      .filter((c) => c.orgId === orgId && c.projectId === projectId)
      .reduce((acc, c) => Math.max(acc, c.position), -1);
    return max + 1;
  }
  async createCategory(input: {
    orgId: string;
    projectId: string;
    name: string;
    color: string;
    position: number;
    audit?: AuditWriteInput;
  }) {
    const row: DiscussionCategoryRecord = {
      id: `00000000-0000-4000-8000-0000000004${String(++this.seq).padStart(2, "0")}`,
      orgId: input.orgId,
      projectId: input.projectId,
      name: input.name,
      color: input.color,
      position: input.position,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.categories.push(row);
    if (input.audit) {
      await this.audits.write({
        ...input.audit,
        resourceId: row.id,
        metadata: { ...(input.audit.metadata ?? {}), categoryId: row.id },
      });
    }
    return row;
  }
  async updateCategory(input: {
    orgId: string;
    projectId: string;
    categoryId: string;
    name?: string;
    color?: string;
    position?: number;
    audit?: AuditWriteInput;
  }) {
    const row = await this.findCategory(input.orgId, input.projectId, input.categoryId);
    if (!row) return null;
    if (input.name !== undefined) row.name = input.name;
    if (input.color !== undefined) row.color = input.color;
    if (input.position !== undefined) row.position = input.position;
    if (input.audit) await this.audits.write(input.audit);
    return row;
  }
  async deleteCategory(
    orgId: string,
    projectId: string,
    categoryId: string,
    audit?: AuditWriteInput,
  ) {
    const idx = this.categories.findIndex(
      (c) => c.id === categoryId && c.orgId === orgId && c.projectId === projectId,
    );
    if (idx < 0) return false;
    this.categories.splice(idx, 1);
    for (const d of this.discussions) {
      if (d.categoryId === categoryId) d.categoryId = null;
    }
    if (audit) await this.audits.write(audit);
    return true;
  }
  async ensureSubscriber(input: { orgId: string; discussionId: string; userId: string }) {
    if (
      this.subscribers.some(
        (s) =>
          s.orgId === input.orgId &&
          s.discussionId === input.discussionId &&
          s.userId === input.userId,
      )
    ) {
      return;
    }
    this.subscribers.push({
      id: `00000000-0000-4000-8000-0000000004${String(++this.seq).padStart(2, "0")}`,
      orgId: input.orgId,
      discussionId: input.discussionId,
      userId: input.userId,
      createdAt: NOW,
    });
  }
  async removeSubscriber(input: { orgId: string; discussionId: string; userId: string }) {
    const idx = this.subscribers.findIndex(
      (s) =>
        s.orgId === input.orgId &&
        s.discussionId === input.discussionId &&
        s.userId === input.userId,
    );
    if (idx < 0) return false;
    this.subscribers.splice(idx, 1);
    return true;
  }
  async isSubscribed(orgId: string, discussionId: string, userId: string) {
    return this.subscribers.some(
      (s) => s.orgId === orgId && s.discussionId === discussionId && s.userId === userId,
    );
  }
  async listSubscribers(orgId: string, projectId: string, discussionId: string) {
    return this.subscribers
      .filter(
        (s) =>
          s.orgId === orgId &&
          s.discussionId === discussionId &&
          !this.disabledUsers.has(s.userId) &&
          this.mentionable.has(s.userId) &&
          this.projectMembers.some(
            (m) => m.orgId === orgId && m.projectId === projectId && m.userId === s.userId,
          ),
      )
      .map((s) => ({
        ...s,
        user: users[s.userId] ?? { id: s.userId, name: "User" },
      }));
  }
  async findNotifiableSubscribers(
    orgId: string,
    projectId: string,
    discussionId: string,
    excludeUserIds: string[] = [],
  ) {
    this.findNotifiableCalls += 1;
    const exclude = new Set(excludeUserIds);
    return this.subscribers
      .filter(
        (s) =>
          s.orgId === orgId &&
          s.discussionId === discussionId &&
          !exclude.has(s.userId) &&
          !this.disabledUsers.has(s.userId) &&
          !this.deletedUsers.has(s.userId) &&
          this.mentionable.has(s.userId) &&
          this.projectMembers.some(
            (m) => m.orgId === orgId && m.projectId === projectId && m.userId === s.userId,
          ),
      )
      .map((s) => ({
        id: s.userId,
        name: users[s.userId]?.name ?? "User",
        email: emails[s.userId] ?? `${s.userId}@example.com`,
      }));
  }
  async isParticipant(orgId: string, discussionId: string, userId: string) {
    return this.participants.some(
      (p) => p.orgId === orgId && p.discussionId === discussionId && p.userId === userId,
    );
  }
  async listParticipantUserIds(orgId: string, discussionId: string) {
    return this.participants
      .filter((p) => p.orgId === orgId && p.discussionId === discussionId)
      .map((p) => p.userId);
  }
  async listEligibleParticipantIds(orgId: string, projectId: string, discussionId: string) {
    return this.participants
      .filter(
        (p) =>
          p.orgId === orgId &&
          p.discussionId === discussionId &&
          this.eligible(orgId, projectId, p.userId),
      )
      .map((p) => p.userId);
  }
  async listActiveAdminManagerIds(orgId: string) {
    return this.orgMembers
      .filter(
        (m) =>
          m.orgId === orgId &&
          !m.disabled &&
          !this.disabledUsers.has(m.userId) &&
          !this.deletedUsers.has(m.userId) &&
          (m.role === "admin" || m.role === "manager"),
      )
      .map((m) => m.userId);
  }
  async listParticipants(orgId: string, projectId: string, discussionId: string) {
    return this.participants
      .filter(
        (p) =>
          p.orgId === orgId &&
          p.discussionId === discussionId &&
          this.eligible(orgId, projectId, p.userId),
      )
      .map((p) => ({
        id: p.id,
        orgId: p.orgId,
        discussionId: p.discussionId,
        userId: p.userId,
        createdAt: p.createdAt,
        user: users[p.userId] ?? { id: p.userId, name: "User" },
      }));
  }
  async addParticipants(input: { orgId: string; discussionId: string; userIds: string[] }) {
    let added = 0;
    for (const userId of input.userIds) {
      if (await this.isParticipant(input.orgId, input.discussionId, userId)) continue;
      this.participants.push({
        id: `part-${input.discussionId}-${userId}`,
        orgId: input.orgId,
        discussionId: input.discussionId,
        userId,
        createdAt: NOW,
      });
      added += 1;
    }
    return added;
  }
  async removeParticipant(input: { orgId: string; discussionId: string; userId: string }) {
    const before = this.participants.length;
    this.participants = this.participants.filter(
      (p) =>
        !(
          p.orgId === input.orgId &&
          p.discussionId === input.discussionId &&
          p.userId === input.userId
        ),
    );
    return this.participants.length < before;
  }
}

function actor(role: OrgRole, userId: string) {
  return { orgId: ORG, projectId: PROJECT, userId, role };
}

describe("DiscussionsService", () => {
  it("creates topic and lists it; client can create", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const created = await service.createDiscussion(actor("client", CLIENT), { title: "Hello" });
    expect(created.title).toBe("Hello");
    expect(created.createdByUserId).toBe(CLIENT);
    const page = await service.listDiscussions(actor("client", CLIENT), {
      limit: 50,
      lifecycle: "active",
    });
    expect(page.discussions).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  it("paginates topics with stable updatedAt|id cursor", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const t1 = await service.createDiscussion(actor("admin", ADMIN), { title: "A" });
    const t2 = await service.createDiscussion(actor("admin", ADMIN), { title: "B" });
    const page0 = await service.listDiscussions(actor("admin", ADMIN), {
      limit: 1,
      lifecycle: "active",
    });
    expect(page0.discussions).toHaveLength(1);
    expect(page0.nextCursor).toBeTruthy();
    const page1 = await service.listDiscussions(actor("admin", ADMIN), {
      limit: 1,
      lifecycle: "active",
      cursor: page0.nextCursor!,
    });
    expect(page1.discussions).toHaveLength(1);
    expect(page1.discussions[0].id).not.toBe(page0.discussions[0].id);
    const ids = new Set([page0.discussions[0].id, page1.discussions[0].id]);
    expect(ids.has(t1.id)).toBe(true);
    expect(ids.has(t2.id)).toBe(true);
  });

  it("lists messages newest-page-first but returns chronological; load more = older", async () => {
    const repo = new FakeRepo();
    const events = new RecordingPublisher();
    const service = new DiscussionsService(repo, events, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Thread" });
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "m1" });
    await service.createMessage(actor("member", MEMBER), topic.id, { body: "m2" });
    await service.createMessage(actor("client", CLIENT), topic.id, { body: "m3" });
    const page0 = await service.listMessages(actor("admin", ADMIN), topic.id, { limit: 2 });
    expect(page0.messages.map((m) => m.body)).toEqual(["m2", "m3"]);
    expect(page0.nextCursor).toBeTruthy();
    const page1 = await service.listMessages(actor("admin", ADMIN), topic.id, {
      limit: 2,
      cursor: page0.nextCursor!,
    });
    expect(page1.messages.map((m) => m.body)).toEqual(["m1"]);
    expect(page1.nextCursor).toBeNull();
  });

  it("publishes discussion_message_added after successful create; not on edit/delete", async () => {
    const repo = new FakeRepo();
    const events = new RecordingPublisher();
    const service = new DiscussionsService(repo, events, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "T" });
    const msg = await service.createMessage(actor("member", MEMBER), topic.id, { body: "hi" });
    expect(events.added).toHaveLength(1);
    const beforeTopicUpdated = (await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt;
    await service.patchMessage(actor("member", MEMBER), topic.id, msg.id, { body: "hi2" });
    expect(events.added).toHaveLength(1);
    expect((await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt).toEqual(
      beforeTopicUpdated,
    );
    await service.deleteMessage(actor("member", MEMBER), topic.id, msg.id);
    expect(events.added).toHaveLength(1);
  });

  it("does not publish when DB write fails", async () => {
    const repo = new FakeRepo();
    repo.failCreateMessage = true;
    const events = new RecordingPublisher();
    const service = new DiscussionsService(repo, events, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "T" });
    await expect(
      service.createMessage(actor("admin", ADMIN), topic.id, { body: "x" }),
    ).rejects.toThrow("db_write_failed");
    expect(events.added).toHaveLength(0);
  });

  it("allows author edit/delete; member cannot moderate others; admin can", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "T" });
    const msg = await service.createMessage(actor("member", MEMBER), topic.id, { body: "mine" });
    await expect(
      service.patchMessage(actor("client", CLIENT), topic.id, msg.id, { body: "nope" }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN });
    await expect(
      service.patchMessage(actor("admin", ADMIN), topic.id, msg.id, { body: "moderated" }),
    ).resolves.toMatchObject({ body: "moderated" });
    await expect(
      service.deleteMessage(actor("admin", ADMIN), topic.id, msg.id),
    ).resolves.toEqual({ id: msg.id });
  });

  it("returns DISCUSSION_NOT_FOUND for missing topic", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    await expect(
      service.getDiscussion(actor("admin", ADMIN), "00000000-0000-4000-8000-000000000099"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND });
  });

  it("hides project from non-member as PROJECT_NOT_FOUND", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    await expect(
      service.listDiscussions(
        { orgId: ORG, projectId: PROJECT, userId: OTHER, role: "member" },
        { limit: 10, lifecycle: "active" },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NOT_FOUND });
  });

  it("records discussion.created audit", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    await service.createDiscussion(actor("admin", ADMIN), { title: "Audited" });
    expect(repo.audits.rows.some((r) => r.action === AuditAction.DISCUSSION_CREATED)).toBe(true);
  });

  it("title edit does not bump updatedAt; creator can rename", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const topic = await service.createDiscussion(actor("client", CLIENT), { title: "Old" });
    await service.createMessage(actor("client", CLIENT), topic.id, { body: "bump" });
    const afterMsg = (await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt;
    const renamed = await service.patchDiscussion(actor("client", CLIENT), topic.id, {
      title: "New",
    });
    expect(renamed.title).toBe("New");
    expect(renamed.updatedAt).toBe(afterMsg.toISOString());
    await expect(
      service.patchDiscussion(actor("member", MEMBER), topic.id, { title: "Hijack" }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN });
  });

  it("archive blocks posts; unarchive restores; trash/restore lifecycle", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Life" });
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "before" });
    const bumped = (await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt;

    await service.archiveDiscussion(actor("admin", ADMIN), topic.id);
    expect((await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt).toEqual(bumped);
    await expect(
      service.createMessage(actor("admin", ADMIN), topic.id, { body: "nope" }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_ARCHIVED });
    const active = await service.listDiscussions(actor("admin", ADMIN), {
      limit: 10,
      lifecycle: "active",
    });
    expect(active.discussions).toHaveLength(0);
    const archived = await service.listDiscussions(actor("admin", ADMIN), {
      limit: 10,
      lifecycle: "archived",
    });
    expect(archived.discussions).toHaveLength(1);

    await service.unarchiveDiscussion(actor("admin", ADMIN), topic.id);
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "again" });

    await service.trashDiscussion(actor("admin", ADMIN), topic.id);
    await expect(
      service.getDiscussion(actor("member", MEMBER), topic.id),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND });
    await expect(
      service.listDiscussions(actor("member", MEMBER), { limit: 10, lifecycle: "trashed" }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN });

    await service.restoreDiscussion(actor("admin", ADMIN), topic.id);
    const restored = await service.getDiscussion(actor("member", MEMBER), topic.id);
    expect(restored.deletedAt).toBeNull();
    expect(restored.archivedAt).toBeNull();
  });

  it("category CRUD and assign; delete category clears topic assignment", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    await expect(
      service.createCategory(actor("member", MEMBER), { name: "General" }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN });
    const cat = await service.createCategory(actor("admin", ADMIN), { name: "General" });
    const topic = await service.createDiscussion(actor("admin", ADMIN), {
      title: "Cat topic",
      categoryId: cat.id,
    });
    expect(topic.categoryId).toBe(cat.id);
    await service.deleteCategory(actor("admin", ADMIN), cat.id);
    expect((await repo.findDiscussion(ORG, PROJECT, topic.id))!.categoryId).toBeNull();
  });

  it("mentions: validates project-visible users, excludes author, one notify per recipient", async () => {
    const repo = new FakeRepo();
    const events = new RecordingPublisher();
    const mentions: { userId: string; messageId: string }[] = [];
    const service = new DiscussionsService(repo, events, { now: () => NOW }, {
      async createDiscussionMention(input) {
        mentions.push({ userId: input.userId, messageId: input.messageId });
        return {
          id: "n1",
          orgId: input.orgId,
          userId: input.userId,
          type: "mention" as const,
          payload: {
            projectId: input.projectId,
            projectName: input.projectName,
            discussionId: input.discussionId,
            discussionTitle: input.discussionTitle,
            messageId: input.messageId,
            reason: "mention" as const,
          },
          readAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        };
      },
      async createDiscussionSubscription() {
        throw new Error("unexpected subscription notify in mention-only fixture");
      },
    });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Mentions" });
    const msg = await service.createMessage(actor("admin", ADMIN), topic.id, {
      body: "Hey @Member @Member @Admin",
      mentionUserIds: [MEMBER, MEMBER, ADMIN, MEMBER],
    });
    // Author excluded; duplicates collapsed -> only MEMBER notified once.
    expect(mentions).toEqual([{ userId: MEMBER, messageId: msg.id }]);
    expect(events.notified).toHaveLength(1);
    expect(events.notified[0]).toMatchObject({
      recipientUserId: MEMBER,
      reason: "mention",
      messageId: msg.id,
      email: "member@example.com",
    });
    expect(events.added).toHaveLength(1);
  });

  it("mentions: rejects non-visible / forged user IDs", async () => {
    const repo = new FakeRepo();
    const events = new RecordingPublisher();
    const service = new DiscussionsService(repo, events, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Bad" });
    await expect(
      service.createMessage(actor("admin", ADMIN), topic.id, {
        body: "x",
        mentionUserIds: [OTHER],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MENTION_INVALID });
    expect(events.notified).toHaveLength(0);
    expect(events.added).toHaveLength(0);
  });

  it("message edit/delete do not emit discussion_notify", async () => {
    const repo = new FakeRepo();
    const events = new RecordingPublisher();
    const service = new DiscussionsService(repo, events, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "T" });
    const msg = await service.createMessage(actor("admin", ADMIN), topic.id, {
      body: "hi @Member",
      mentionUserIds: [MEMBER],
    });
    expect(events.notified).toHaveLength(1);
    await service.patchMessage(actor("admin", ADMIN), topic.id, msg.id, {
      body: "edited @Client",
    });
    await service.deleteMessage(actor("admin", ADMIN), topic.id, msg.id);
    expect(events.notified).toHaveLength(1);
    expect(events.added).toHaveLength(1);
  });

  it("creator auto-subscribe; subscribe/unsubscribe; duplicate subscribe", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Sub" });
    expect(await repo.isSubscribed(ORG, topic.id, ADMIN)).toBe(true);
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    const listed = await service.listSubscribers(actor("member", MEMBER), topic.id);
    expect(listed.subscribed).toBe(true);
    expect(listed.subscribers.map((s) => s.userId).sort()).toEqual([ADMIN, MEMBER].sort());
    await service.unsubscribeMe(actor("member", MEMBER), topic.id);
    expect(await repo.isSubscribed(ORG, topic.id, MEMBER)).toBe(false);
  });

  it("subscriber list omits non-visible/disabled; subscribed flag stays DB-true", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Vis" });
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    const ghost = "00000000-0000-4000-8000-000000000099";
    await repo.ensureSubscriber({ orgId: ORG, discussionId: topic.id, userId: ghost });
    // Ghost has no project membership -> omitted from list; DB row retained.
    expect(await repo.isSubscribed(ORG, topic.id, ghost)).toBe(true);
    let listed = await service.listSubscribers(actor("admin", ADMIN), topic.id);
    expect(listed.subscribers.map((s) => s.userId).sort()).toEqual([ADMIN, MEMBER].sort());

    repo.disabledUsers.add(MEMBER);
    repo.mentionable.delete(MEMBER);
    listed = await service.listSubscribers(actor("admin", ADMIN), topic.id);
    expect(listed.subscribers.map((s) => s.userId)).toEqual([ADMIN]);
    expect(await repo.isSubscribed(ORG, topic.id, MEMBER)).toBe(true);

    const asMember = await service.listSubscribers(actor("member", MEMBER), topic.id);
    expect(asMember.subscribed).toBe(true);
    expect(asMember.subscribers.some((s) => s.userId === MEMBER)).toBe(false);
  });

  it("first-message-author auto-subscribe", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "First" });
    expect(await repo.isSubscribed(ORG, topic.id, MEMBER)).toBe(false);
    await service.createMessage(actor("member", MEMBER), topic.id, { body: "hello" });
    expect(await repo.isSubscribed(ORG, topic.id, MEMBER)).toBe(true);
  });

  it("archived blocks subscribe; unsubscribe still allowed", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Arch" });
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    await service.archiveDiscussion(actor("admin", ADMIN), topic.id);
    await expect(service.subscribeMe(actor("client", CLIENT), topic.id)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_ARCHIVED,
    });
    await service.unsubscribeMe(actor("member", MEMBER), topic.id);
    expect(await repo.isSubscribed(ORG, topic.id, MEMBER)).toBe(false);
  });

  it("trashed - member cannot manage; moderator can unsubscribe only", async () => {
    const repo = new FakeRepo();
    const service = new DiscussionsService(repo, noopDiscussionEventPublisher, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Trash" });
    await service.subscribeMe(actor("admin", ADMIN), topic.id);
    await service.trashDiscussion(actor("admin", ADMIN), topic.id);
    await expect(service.subscribeMe(actor("member", MEMBER), topic.id)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_NOT_FOUND,
    });
    await expect(service.unsubscribeMe(actor("member", MEMBER), topic.id)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_NOT_FOUND,
    });
    await expect(service.subscribeMe(actor("admin", ADMIN), topic.id)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_TRASHED,
    });
    await service.unsubscribeMe(actor("admin", ADMIN), topic.id);
    expect(await repo.isSubscribed(ORG, topic.id, ADMIN)).toBe(false);
  });

  it("restore keeps subscribers; subscription fan-out resumes", async () => {
    const repo = new FakeRepo();
    const events = new RecordingPublisher();
    const notifs: { userId: string; type: string }[] = [];
    const service = new DiscussionsService(repo, events, { now: () => NOW }, {
      async createDiscussionMention(input) {
        notifs.push({ userId: input.userId, type: "mention" });
        return {
          id: "n",
          orgId: input.orgId,
          userId: input.userId,
          type: "mention" as const,
          payload: { projectId: input.projectId, projectName: input.projectName, reason: "mention" as const },
          readAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        };
      },
      async createDiscussionSubscription(input) {
        notifs.push({ userId: input.userId, type: "discussion_message" });
        return {
          id: "n",
          orgId: input.orgId,
          userId: input.userId,
          type: "discussion_message" as const,
          payload: {
            projectId: input.projectId,
            projectName: input.projectName,
            reason: "subscription" as const,
          },
          readAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        };
      },
    });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Keep" });
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    await service.trashDiscussion(actor("admin", ADMIN), topic.id);
    await service.restoreDiscussion(actor("admin", ADMIN), topic.id);
    expect(await repo.isSubscribed(ORG, topic.id, MEMBER)).toBe(true);
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "back" });
    expect(notifs).toEqual([{ userId: MEMBER, type: "discussion_message" }]);
    expect(events.notified).toHaveLength(1);
    expect(events.notified[0]?.reason).toBe("subscription");
  });

  it("subscriber-only, mention-only, mention+subscriber dedupe; author excluded", async () => {
    const repo = new FakeRepo();
    const events = new RecordingPublisher();
    const notifs: { userId: string; type: string; reason: string }[] = [];
    const notifications = {
      async createDiscussionMention(input: {
        userId: string;
        orgId: string;
        projectId: string;
        projectName: string;
        discussionId: string;
        discussionTitle: string;
        messageId: string;
        authorUserId: string;
        authorName: string;
      }) {
        notifs.push({ userId: input.userId, type: "mention", reason: "mention" });
        return {
          id: "n",
          orgId: input.orgId,
          userId: input.userId,
          type: "mention" as const,
          payload: { projectId: input.projectId, projectName: input.projectName, reason: "mention" as const },
          readAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        };
      },
      async createDiscussionSubscription(input: {
        userId: string;
        orgId: string;
        projectId: string;
        projectName: string;
        discussionId: string;
        discussionTitle: string;
        messageId: string;
        authorUserId: string;
        authorName: string;
      }) {
        notifs.push({
          userId: input.userId,
          type: "discussion_message",
          reason: "subscription",
        });
        return {
          id: "n",
          orgId: input.orgId,
          userId: input.userId,
          type: "discussion_message" as const,
          payload: {
            projectId: input.projectId,
            projectName: input.projectName,
            reason: "subscription" as const,
          },
          readAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        };
      },
    };
    const service = new DiscussionsService(repo, events, { now: () => NOW }, notifications);

    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Fan" });
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    await service.subscribeMe(actor("client", CLIENT), topic.id);

    // Subscriber-only for MEMBER+CLIENT; author ADMIN excluded.
    events.notified = [];
    notifs.length = 0;
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "sub only" });
    expect(notifs.map((n) => n.userId).sort()).toEqual([CLIENT, MEMBER].sort());
    expect(notifs.every((n) => n.type === "discussion_message")).toBe(true);
    expect(events.notified).toHaveLength(2);
    expect(events.notified.every((e) => e.reason === "subscription")).toBe(true);
    expect(repo.findNotifiableCalls).toBe(1);

    // Mention + subscriber for MEMBER -> mention wins; CLIENT still subscription.
    events.notified = [];
    notifs.length = 0;
    await service.createMessage(actor("admin", ADMIN), topic.id, {
      body: "hi",
      mentionUserIds: [MEMBER],
    });
    expect(notifs).toEqual(
      expect.arrayContaining([
        { userId: MEMBER, type: "mention", reason: "mention" },
        { userId: CLIENT, type: "discussion_message", reason: "subscription" },
      ]),
    );
    expect(notifs).toHaveLength(2);
    expect(events.notified).toHaveLength(2);
    expect(events.notified.find((e) => e.recipientUserId === MEMBER)?.reason).toBe("mention");
    expect(events.notified.find((e) => e.recipientUserId === CLIENT)?.reason).toBe("subscription");

    // Mention-only (unsubscribe CLIENT first).
    await service.unsubscribeMe(actor("client", CLIENT), topic.id);
    events.notified = [];
    notifs.length = 0;
    await service.createMessage(actor("admin", ADMIN), topic.id, {
      body: "only mention client + member still subscribed",
      mentionUserIds: [CLIENT],
    });
    expect(notifs).toEqual(
      expect.arrayContaining([
        { userId: CLIENT, type: "mention", reason: "mention" },
        { userId: MEMBER, type: "discussion_message", reason: "subscription" },
      ]),
    );
    expect(notifs).toHaveLength(2);
    expect(events.notified.map((e) => e.recipientUserId).sort()).toEqual(
      [CLIENT, MEMBER].sort(),
    );
  });

  it("disabled / non-visible subscriber excluded from fan-out", async () => {
    const repo = new FakeRepo();
    const events = new RecordingPublisher();
    const service = new DiscussionsService(repo, events, { now: () => NOW }, {
      async createDiscussionMention() {
        throw new Error("should not mention");
      },
      async createDiscussionSubscription() {
        throw new Error("should not subscription");
      },
    });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Vis" });
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    repo.disabledUsers.add(MEMBER);
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "x" });
    expect(events.notified).toHaveLength(0);

    repo.disabledUsers.delete(MEMBER);
    repo.projectMembers = repo.projectMembers.filter((m) => m.userId !== MEMBER);
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "y" });
    expect(events.notified).toHaveLength(0);
  });

  it("no subscriber fan-out on edit/delete", async () => {
    const repo = new FakeRepo();
    const events = new RecordingPublisher();
    const service = new DiscussionsService(repo, events, { now: () => NOW });
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Ed" });
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    const msg = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "one" });
    const before = events.notified.length;
    await service.patchMessage(actor("admin", ADMIN), topic.id, msg.id, { body: "two" });
    await service.deleteMessage(actor("admin", ADMIN), topic.id, msg.id);
    expect(events.notified).toHaveLength(before);
  });
});

const SECOND = "00000000-0000-4000-8000-000000000008";
const MANAGER = "00000000-0000-4000-8000-000000000009";
const FORGED = "00000000-0000-4000-8000-000000000099";

function enroll(repo: FakeRepo, userId: string, role: OrgRole, name: string) {
  users[userId] = { id: userId, name };
  emails[userId] = `${name.toLowerCase()}@example.com`;
  repo.mentionable.add(userId);
  repo.projectMembers.push({ orgId: ORG, projectId: PROJECT, userId, role });
  repo.orgMembers.push({ orgId: ORG, userId, role, disabled: false });
}

function notifyRecorder() {
  const rows: { userId: string; type: "mention" | "discussion_message" }[] = [];
  return {
    rows,
    async createDiscussionMention(
      input: Parameters<NotificationsService["createDiscussionMention"]>[0],
    ) {
      rows.push({ userId: input.userId, type: "mention" });
      return {
        id: `n${rows.length}`,
        orgId: input.orgId,
        userId: input.userId,
        type: "mention" as const,
        payload: {
          projectId: input.projectId,
          projectName: input.projectName,
          discussionId: input.discussionId,
          discussionTitle: input.discussionTitle,
          messageId: input.messageId,
          authorUserId: input.authorUserId,
          authorName: input.authorName,
          reason: "mention" as const,
        },
        readAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async createDiscussionSubscription(
      input: Parameters<NotificationsService["createDiscussionSubscription"]>[0],
    ) {
      rows.push({ userId: input.userId, type: "discussion_message" });
      return {
        id: `n${rows.length}`,
        orgId: input.orgId,
        userId: input.userId,
        type: "discussion_message" as const,
        payload: {
          projectId: input.projectId,
          projectName: input.projectName,
          discussionId: input.discussionId,
          discussionTitle: input.discussionTitle,
          messageId: input.messageId,
          authorUserId: input.authorUserId,
          authorName: input.authorName,
          reason: "subscription" as const,
        },
        readAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
  };
}

describe("Discussion private visibility", () => {
  function setup() {
    const repo = new FakeRepo();
    enroll(repo, SECOND, "member", "Second");
    enroll(repo, MANAGER, "manager", "Manager");
    const events = new RecordingPublisher();
    const notifications = notifyRecorder();
    const service = new DiscussionsService(repo, events, { now: () => NOW }, notifications);
    return { repo, events, notifications, service };
  }

  it("keeps public topics visible to every project role and org-wide page sync", async () => {
    const { service, events, notifications } = setup();
    const topic = await service.createDiscussion(actor("member", MEMBER), { title: "Public" });
    expect(topic.visibility).toBe("public");
    expect(topic.participantCount).toBe(0);
    const listed = await service.listDiscussions(actor("client", CLIENT), {
      limit: 50,
      lifecycle: "active",
    });
    expect(listed.discussions).toHaveLength(1);
    expect(listed.discussions[0]?.title).toBe("Public");
    await service.createMessage(actor("member", MEMBER), topic.id, { body: "hi" });
    expect(events.added).toHaveLength(1);
    expect(events.added[0]?.recipientUserId).toBeUndefined();
    expect(notifications.rows).toHaveLength(0);
    expect(events.notified).toHaveLength(0);
  });

  it("filters private topics before pagination for non-participants", async () => {
    const { service } = setup();
    const priv = await service.createDiscussion(actor("member", MEMBER), {
      title: "Secret",
      visibility: "private",
      participantUserIds: [CLIENT],
    });
    await service.createMessage(actor("member", MEMBER), priv.id, { body: "bump" });
    await service.createDiscussion(actor("member", MEMBER), { title: "Open" });
    const page = await service.listDiscussions(actor("member", SECOND), {
      limit: 1,
      lifecycle: "active",
    });
    expect(page.discussions).toHaveLength(1);
    expect(page.discussions[0]?.title).toBe("Open");
    expect(page.nextCursor).toBeNull();
  });

  it("hides private get/messages from a non-participant and shows them to participants and admin/manager", async () => {
    const { service } = setup();
    const topic = await service.createDiscussion(actor("member", MEMBER), {
      title: "Secret",
      visibility: "private",
      participantUserIds: [CLIENT],
    });
    expect(topic.participantCount).toBe(2);
    await expect(service.getDiscussion(actor("member", SECOND), topic.id)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_NOT_FOUND,
    });
    await expect(
      service.listMessages(actor("member", SECOND), topic.id, { limit: 50 }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND });
    await expect(service.getDiscussion(actor("client", CLIENT), topic.id)).resolves.toMatchObject({
      title: "Secret",
    });
    await expect(service.getDiscussion(actor("admin", ADMIN), topic.id)).resolves.toMatchObject({
      visibility: "private",
    });
    await expect(service.getDiscussion(actor("manager", MANAGER), topic.id)).resolves.toMatchObject({
      id: topic.id,
    });
    const adminList = await service.listDiscussions(actor("admin", ADMIN), {
      limit: 50,
      lifecycle: "active",
    });
    expect(adminList.discussions).toHaveLength(1);
    await expect(service.getDiscussion(actor("member", MEMBER), FORGED)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_NOT_FOUND,
    });
  });

  it("adds and removes participants; creator cannot be removed", async () => {
    const { repo, service } = setup();
    const topic = await service.createDiscussion(actor("member", MEMBER), {
      title: "Secret",
      visibility: "private",
      participantUserIds: [CLIENT],
    });
    await service.addParticipants(actor("member", MEMBER), topic.id, [SECOND]);
    const afterAdd = await service.listDiscussions(actor("member", SECOND), {
      limit: 50,
      lifecycle: "active",
    });
    expect(afterAdd.discussions).toHaveLength(1);
    expect((await service.getDiscussion(actor("member", MEMBER), topic.id)).participantCount).toBe(3);
    await expect(
      service.removeParticipant(actor("member", MEMBER), topic.id, MEMBER),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_PARTICIPANT_REQUIRED });
    expect(await repo.isParticipant(ORG, topic.id, MEMBER)).toBe(true);
    await service.removeParticipant(actor("admin", ADMIN), topic.id, SECOND);
    await expect(service.getDiscussion(actor("member", SECOND), topic.id)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_NOT_FOUND,
    });
    expect(await repo.listParticipantUserIds(ORG, topic.id)).toHaveLength(2);
    expect((await service.getDiscussion(actor("client", CLIENT), topic.id)).participantCount).toBe(2);
  });

  it("lets a client create a private topic and an admin moderate without a participant row", async () => {
    const { repo, service } = setup();
    const topic = await service.createDiscussion(actor("client", CLIENT), {
      title: "Client private",
      visibility: "private",
      participantUserIds: [MEMBER],
    });
    expect(topic.createdByUserId).toBe(CLIENT);
    expect(topic.participantCount).toBe(2);
    await expect(service.getDiscussion(actor("member", SECOND), topic.id)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_NOT_FOUND,
    });
    expect(await repo.isParticipant(ORG, topic.id, ADMIN)).toBe(false);
    const archived = await service.archiveDiscussion(actor("admin", ADMIN), topic.id);
    expect(archived.archivedAt).toBeTruthy();
    await expect(
      service.createMessage(actor("member", MEMBER), topic.id, { body: "nope" }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_ARCHIVED });
    await service.trashDiscussion(actor("manager", MANAGER), topic.id);
    await expect(service.getDiscussion(actor("client", CLIENT), topic.id)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_NOT_FOUND,
    });
    await expect(service.getDiscussion(actor("admin", ADMIN), topic.id)).resolves.toMatchObject({
      deletedAt: expect.any(String),
    });
    expect(await repo.listParticipantUserIds(ORG, topic.id)).toHaveLength(2);
    await service.restoreDiscussion(actor("admin", ADMIN), topic.id);
    await expect(service.getDiscussion(actor("member", MEMBER), topic.id)).resolves.toMatchObject({
      deletedAt: null,
      archivedAt: null,
    });
  });

  it("drops participantCount when project membership is lost and keeps the row", async () => {
    const { repo, service } = setup();
    const topic = await service.createDiscussion(actor("member", MEMBER), {
      title: "Secret",
      visibility: "private",
      participantUserIds: [SECOND],
    });
    expect(topic.participantCount).toBe(2);
    repo.projectMembers = repo.projectMembers.filter((m) => m.userId !== SECOND);
    expect((await service.getDiscussion(actor("admin", ADMIN), topic.id)).participantCount).toBe(1);
    expect(await repo.listParticipantUserIds(ORG, topic.id)).toEqual([MEMBER, SECOND]);
    await expect(service.getDiscussion(actor("member", SECOND), topic.id)).rejects.toMatchObject({
      code: ErrorCode.PROJECT_NOT_FOUND,
    });
  });

  it("requires mention targets to be participants and does not grant access", async () => {
    const { repo, events, notifications, service } = setup();
    const topic = await service.createDiscussion(actor("member", MEMBER), {
      title: "Secret",
      visibility: "private",
      participantUserIds: [CLIENT],
    });
    await expect(
      service.createMessage(actor("member", MEMBER), topic.id, {
        body: "hi @Second",
        mentionUserIds: [SECOND],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MENTION_INVALID });
    expect(events.added).toHaveLength(0);
    expect(notifications.rows).toHaveLength(0);
    expect(await repo.isParticipant(ORG, topic.id, SECOND)).toBe(false);
    await service.createMessage(actor("member", MEMBER), topic.id, {
      body: "hi @Client",
      mentionUserIds: [CLIENT],
    });
    expect(notifications.rows).toEqual([{ userId: CLIENT, type: "mention" }]);
    expect(events.notified).toHaveLength(1);
    expect(events.notified[0]?.reason).toBe("mention");
    expect(events.added.map((event) => event.recipientUserId).sort()).toEqual(
      [ADMIN, CLIENT, MANAGER, MEMBER].sort(),
    );
    expect(events.added).toHaveLength(4);
  });

  it("notifies an eligible non-participant admin subscriber and keeps page-sync separate", async () => {
    const { events, notifications, service } = setup();
    const topic = await service.createDiscussion(actor("member", MEMBER), { title: "Soon private" });
    await service.subscribeMe(actor("admin", ADMIN), topic.id);
    await service.subscribeMe(actor("member", SECOND), topic.id);
    await service.patchDiscussion(actor("member", MEMBER), topic.id, {
      visibility: "private",
      participantUserIds: [CLIENT],
    });
    const listed = await service.listSubscribers(actor("member", MEMBER), topic.id);
    expect(listed.subscribers.map((row) => row.userId).sort()).toEqual([ADMIN, MEMBER].sort());
    expect(listed.subscribers).toHaveLength(2);
    await service.createMessage(actor("member", MEMBER), topic.id, { body: "hello" });
    expect(notifications.rows).toEqual([{ userId: ADMIN, type: "discussion_message" }]);
    expect(events.notified.map((event) => event.recipientUserId)).toEqual([ADMIN]);
    expect(events.added).toHaveLength(4);
    expect(events.added.every((event) => event.recipientUserId)).toBe(true);
    expect(events.added.map((event) => event.recipientUserId).sort()).toEqual(
      [ADMIN, CLIENT, MANAGER, MEMBER].sort(),
    );
    expect(events.notified).toHaveLength(1);
  });

  it("rejects a participant set larger than 50 including the creator", async () => {
    const { repo, service } = setup();
    const extra: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      const id = `00000000-0000-4000-8000-0000000100${String(i).padStart(2, "0")}`;
      enroll(repo, id, "member", `P${i}`);
      extra.push(id);
    }
    await expect(
      service.createDiscussion(actor("member", MEMBER), {
        title: "Too many",
        visibility: "private",
        participantUserIds: extra,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_PARTICIPANT_LIMIT });
    const okIds = extra.slice(0, 49);
    const topic = await service.createDiscussion(actor("member", MEMBER), {
      title: "Full",
      visibility: "private",
      participantUserIds: okIds,
    });
    expect(topic.participantCount).toBe(50);
  });
});

describe("Discussion threading", () => {
  function setup() {
    const repo = new FakeRepo();
    enroll(repo, SECOND, "member", "Second");
    enroll(repo, MANAGER, "manager", "Manager");
    const events = new RecordingPublisher();
    const notifications = notifyRecorder();
    const service = new DiscussionsService(
      repo,
      events,
      { now: () => NOW },
      notifications as unknown as ConstructorParameters<typeof DiscussionsService>[3],
    );
    return { repo, events, notifications, service };
  }

  it("top-level list excludes replies and carries replyCount; replies list is chronological", async () => {
    const { service } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Threads" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    expect(root.parentMessageId).toBeNull();
    expect(root.replyCount).toBe(0);
    const r1 = await service.createReply(actor("member", MEMBER), topic.id, root.id, { body: "r1" });
    await service.createReply(actor("client", CLIENT), topic.id, root.id, { body: "r2" });
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "second root" });
    expect(r1.parentMessageId).toBe(root.id);
    expect("replyCount" in r1).toBe(false);

    const top = await service.listMessages(actor("member", MEMBER), topic.id, { limit: 50 });
    expect(top.messages.map((m) => m.body)).toEqual(["root", "second root"]);
    expect(top.messages.map((m) => m.replyCount)).toEqual([2, 0]);
    expect(top.messages.every((m) => m.parentMessageId === null)).toBe(true);

    const replies = await service.listReplies(actor("client", CLIENT), topic.id, root.id, {
      limit: 50,
    });
    expect(replies.messages.map((m) => m.body)).toEqual(["r1", "r2"]);
    expect(replies.nextCursor).toBeNull();
  });

  it("paginates top-level messages without replies shifting the cursor", async () => {
    const { service } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Pages" });
    const m1 = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "m1" });
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "m2" });
    await service.createReply(actor("admin", ADMIN), topic.id, m1.id, { body: "reply" });
    await service.createMessage(actor("admin", ADMIN), topic.id, { body: "m3" });
    const page0 = await service.listMessages(actor("admin", ADMIN), topic.id, { limit: 2 });
    expect(page0.messages.map((m) => m.body)).toEqual(["m2", "m3"]);
    const page1 = await service.listMessages(actor("admin", ADMIN), topic.id, {
      limit: 2,
      cursor: page0.nextCursor!,
    });
    expect(page1.messages.map((m) => m.body)).toEqual(["m1"]);
    expect(page1.nextCursor).toBeNull();
  });

  it("paginates replies newest-page-first; load more = older", async () => {
    const { service } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Long" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    for (const body of ["a", "b", "c"]) {
      await service.createReply(actor("admin", ADMIN), topic.id, root.id, { body });
    }
    const page0 = await service.listReplies(actor("admin", ADMIN), topic.id, root.id, { limit: 2 });
    expect(page0.messages.map((m) => m.body)).toEqual(["b", "c"]);
    const page1 = await service.listReplies(actor("admin", ADMIN), topic.id, root.id, {
      limit: 2,
      cursor: page0.nextCursor!,
    });
    expect(page1.messages.map((m) => m.body)).toEqual(["a"]);
    expect(page1.nextCursor).toBeNull();
  });

  it("rejects reply-to-reply with DISCUSSION_REPLY_NESTING and forged parents with 404", async () => {
    const { service, repo, events } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Nest" });
    const other = await service.createDiscussion(actor("admin", ADMIN), { title: "Other" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    const reply = await service.createReply(actor("admin", ADMIN), topic.id, root.id, {
      body: "reply",
    });
    const foreign = await service.createMessage(actor("admin", ADMIN), other.id, { body: "x" });
    const before = events.added.length;
    await expect(
      service.createReply(actor("member", MEMBER), topic.id, reply.id, { body: "deep" }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_REPLY_NESTING, statusCode: 400 });
    await expect(
      service.listReplies(actor("member", MEMBER), topic.id, reply.id, { limit: 50 }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_REPLY_NESTING });
    await expect(
      service.createReply(actor("member", MEMBER), topic.id, foreign.id, { body: "cross" }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, statusCode: 404 });
    await expect(
      service.listReplies(actor("member", MEMBER), topic.id, FORGED, { limit: 50 }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND });
    expect(events.added).toHaveLength(before);
    expect(repo.messages.filter((m) => m.parentMessageId === reply.id)).toHaveLength(0);
  });

  it("maps a parent deleted mid-request (FK P2003) to DISCUSSION_MESSAGE_NOT_FOUND", async () => {
    const { service, repo, events } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Race" });
    const ghost: DiscussionMessageRecord = {
      id: FORGED,
      orgId: ORG,
      discussionId: topic.id,
      parentMessageId: null,
      authorId: ADMIN,
      body: "gone",
      createdAt: NOW,
      updatedAt: NOW,
      author: users[ADMIN]!,
    };
    repo.findMessage = async () => ghost;
    await expect(
      service.createReply(actor("admin", ADMIN), topic.id, FORGED, { body: "late" }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, statusCode: 404 });
    expect(events.added).toHaveLength(0);
  });

  it("reply uses writable-topic gates: archived 409, trashed 409 for admin, client allowed", async () => {
    const { service } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Gates" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    await expect(
      service.createReply(actor("client", CLIENT), topic.id, root.id, { body: "client ok" }),
    ).resolves.toMatchObject({ parentMessageId: root.id });
    await service.archiveDiscussion(actor("admin", ADMIN), topic.id);
    await expect(
      service.createReply(actor("member", MEMBER), topic.id, root.id, { body: "no" }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_ARCHIVED });
    const archivedReplies = await service.listReplies(actor("member", MEMBER), topic.id, root.id, {
      limit: 50,
    });
    expect(archivedReplies.messages).toHaveLength(1);
    await service.trashDiscussion(actor("admin", ADMIN), topic.id);
    await expect(
      service.createReply(actor("admin", ADMIN), topic.id, root.id, { body: "no" }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_TRASHED });
    await expect(
      service.listReplies(actor("member", MEMBER), topic.id, root.id, { limit: 50 }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND });
    const adminTrashed = await service.listReplies(actor("admin", ADMIN), topic.id, root.id, {
      limit: 50,
    });
    expect(adminTrashed.messages).toHaveLength(1);
  });

  it("reply bumps topic updatedAt, auto-subscribes the author, and counts in messageCount", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Bump" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    const afterRoot = (await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt;
    expect(await repo.isSubscribed(ORG, topic.id, SECOND)).toBe(false);
    await service.createReply(actor("member", SECOND), topic.id, root.id, { body: "reply" });
    const afterReply = (await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt;
    expect(afterReply.getTime()).toBeGreaterThan(afterRoot.getTime());
    expect(await repo.isSubscribed(ORG, topic.id, SECOND)).toBe(true);
    const listed = await service.listDiscussions(actor("admin", ADMIN), {
      limit: 50,
      lifecycle: "active",
    });
    expect(listed.discussions[0]?.messageCount).toBe(2);
    expect(
      repo.audits.rows.some(
        (row) =>
          row.action === AuditAction.DISCUSSION_MESSAGE_CREATED &&
          (row.metadata as { parentMessageId?: string }).parentMessageId === root.id,
      ),
    ).toBe(true);
  });

  it("reply edit/delete keep existing semantics and do not publish or bump updatedAt", async () => {
    const { service, repo, events } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Edit" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    const reply = await service.createReply(actor("member", MEMBER), topic.id, root.id, {
      body: "mine",
    });
    const published = events.added.length;
    const notified = events.notified.length;
    const bumped = (await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt;
    await expect(
      service.patchMessage(actor("client", CLIENT), topic.id, reply.id, { body: "hijack" }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN });
    const edited = await service.patchMessage(actor("member", MEMBER), topic.id, reply.id, {
      body: "edited",
    });
    expect(edited).toMatchObject({ body: "edited", parentMessageId: root.id });
    const editedRoot = await service.patchMessage(actor("admin", ADMIN), topic.id, root.id, {
      body: "root edited",
    });
    expect(editedRoot.replyCount).toBe(1);
    await service.deleteMessage(actor("admin", ADMIN), topic.id, reply.id);
    expect(repo.messages.some((m) => m.id === root.id)).toBe(true);
    const top = await service.listMessages(actor("admin", ADMIN), topic.id, { limit: 50 });
    expect(top.messages[0]?.replyCount).toBe(0);
    expect(events.added).toHaveLength(published);
    expect(events.notified).toHaveLength(notified);
    expect((await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt).toEqual(bumped);
  });

  it("deleting a parent cascades its replies and records deletedReplyCount", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Cascade" });
    const root = await service.createMessage(actor("member", MEMBER), topic.id, { body: "root" });
    const keep = await service.createMessage(actor("member", MEMBER), topic.id, { body: "keep" });
    await service.createReply(actor("client", CLIENT), topic.id, root.id, { body: "r1" });
    await service.createReply(actor("admin", ADMIN), topic.id, root.id, { body: "r2" });
    await service.deleteMessage(actor("member", MEMBER), topic.id, root.id);
    expect(repo.messages.map((m) => m.id)).toEqual([keep.id]);
    const deletedAudit = repo.audits.rows.find(
      (row) => row.action === AuditAction.DISCUSSION_MESSAGE_DELETED && row.resourceId === root.id,
    );
    expect(deletedAudit?.metadata).toMatchObject({ deletedReplyCount: 2 });
    await expect(
      service.listReplies(actor("admin", ADMIN), topic.id, root.id, { limit: 50 }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND });
  });

  it("reply notifications reuse mentions ∪ subscribers; author excluded; mention wins", async () => {
    const { service, events, notifications } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Notify" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    await service.subscribeMe(actor("client", CLIENT), topic.id);
    events.notified = [];
    notifications.rows.length = 0;
    const reply = await service.createReply(actor("member", MEMBER), topic.id, root.id, {
      body: "hi @Client",
      mentionUserIds: [CLIENT],
    });
    expect(notifications.rows).toEqual(
      expect.arrayContaining([
        { userId: CLIENT, type: "mention" },
        { userId: ADMIN, type: "discussion_message" },
      ]),
    );
    expect(notifications.rows).toHaveLength(2);
    expect(events.notified.every((event) => event.messageId === reply.id)).toBe(true);
    expect(events.notified.find((e) => e.recipientUserId === CLIENT)?.reason).toBe("mention");
    expect(events.notified.some((e) => e.recipientUserId === MEMBER)).toBe(false);
    await expect(
      service.createReply(actor("member", MEMBER), topic.id, root.id, {
        body: "bad",
        mentionUserIds: [OTHER],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MENTION_INVALID });
  });

  it("public reply page sync is one org-wide event carrying parentMessageId", async () => {
    const { service, events } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Sync" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    expect(events.added.at(-1)?.parentMessageId).toBeUndefined();
    events.added = [];
    const reply = await service.createReply(actor("member", MEMBER), topic.id, root.id, {
      body: "reply",
    });
    expect(events.added).toHaveLength(1);
    expect(events.added[0]).toMatchObject({
      messageId: reply.id,
      parentMessageId: root.id,
      discussionId: topic.id,
    });
    expect(events.added[0]?.recipientUserId).toBeUndefined();
  });

  it("private topic: non-participant 404 on replies; participants and admin/manager allowed; per-reader page sync", async () => {
    const { service, events } = setup();
    const topic = await service.createDiscussion(actor("member", MEMBER), {
      title: "Secret",
      visibility: "private",
      participantUserIds: [CLIENT],
    });
    const root = await service.createMessage(actor("member", MEMBER), topic.id, { body: "root" });
    await expect(
      service.listReplies(actor("member", SECOND), topic.id, root.id, { limit: 50 }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND });
    await expect(
      service.createReply(actor("member", SECOND), topic.id, root.id, { body: "sneak" }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND });
    await expect(
      service.createReply(actor("member", MEMBER), topic.id, root.id, {
        body: "hi @Second",
        mentionUserIds: [SECOND],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MENTION_INVALID });
    await service.createReply(actor("client", CLIENT), topic.id, root.id, { body: "participant" });
    await service.createReply(actor("manager", MANAGER), topic.id, root.id, { body: "manager" });
    events.added = [];
    const reply = await service.createReply(actor("admin", ADMIN), topic.id, root.id, {
      body: "admin",
    });
    expect(events.added.map((e) => e.recipientUserId).sort()).toEqual(
      [ADMIN, CLIENT, MANAGER, MEMBER].sort(),
    );
    expect(events.added.every((e) => e.parentMessageId === root.id && e.messageId === reply.id)).toBe(
      true,
    );
    const replies = await service.listReplies(actor("client", CLIENT), topic.id, root.id, {
      limit: 50,
    });
    expect(replies.messages).toHaveLength(3);
    await service.removeParticipant(actor("member", MEMBER), topic.id, CLIENT);
    await expect(
      service.listReplies(actor("client", CLIENT), topic.id, root.id, { limit: 50 }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND });
  });
});

describe("Discussion reactions", () => {
  function setup() {
    const repo = new FakeRepo();
    enroll(repo, SECOND, "member", "Second");
    enroll(repo, MANAGER, "manager", "Manager");
    const events = new RecordingPublisher();
    const notifications = notifyRecorder();
    const service = new DiscussionsService(
      repo,
      events,
      { now: () => NOW },
      notifications as unknown as ConstructorParameters<typeof DiscussionsService>[3],
    );
    return { repo, events, notifications, service };
  }

  function reactionAudits(repo: FakeRepo) {
    return repo.audits.rows.filter(
      (row) =>
        row.action === AuditAction.DISCUSSION_MESSAGE_REACTION_ADDED ||
        row.action === AuditAction.DISCUSSION_MESSAGE_REACTION_REMOVED,
    );
  }

  it("accepts all six stable keys and rejects unknown or Unicode types at validation", () => {
    expect(DISCUSSION_REACTION_TYPES).toEqual([
      "thumbs_up",
      "heart",
      "laugh",
      "celebrate",
      "eyes",
      "check",
    ]);
    const base = { orgId: ORG, projectId: PROJECT, discussionId: FORGED, messageId: FORGED };
    for (const type of DISCUSSION_REACTION_TYPES) {
      expect(reactionParamsSchema.safeParse({ ...base, type }).success).toBe(true);
    }
    for (const type of ["smile", "👍", "THUMBS_UP", ""]) {
      expect(reactionParamsSchema.safeParse({ ...base, type }).success).toBe(false);
    }
  });

  it("adds every type and returns the summary in fixed type order with counts and reactedByMe", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "React" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    expect(root.reactions).toEqual([]);
    let last: Awaited<ReturnType<DiscussionsService["addReaction"]>> | undefined;
    for (const type of [...DISCUSSION_REACTION_TYPES].reverse()) {
      last = await service.addReaction(actor("member", MEMBER), topic.id, root.id, type);
    }
    expect(last).toEqual({
      messageId: root.id,
      reactions: DISCUSSION_REACTION_TYPES.map((type) => ({ type, count: 1, reactedByMe: true })),
    });
    expect(repo.reactions.map((row) => row.type).sort()).toEqual(
      [...DISCUSSION_REACTION_TYPES].sort(),
    );
    const asAdmin = await service.listMessages(actor("admin", ADMIN), topic.id, { limit: 50 });
    expect(asAdmin.messages[0]?.reactions.every((r) => r.count === 1 && !r.reactedByMe)).toBe(true);
  });

  it("duplicate PUT keeps one row and one audit; DELETE is idempotent and audits only real removals", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Idem" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    const first = await service.addReaction(actor("member", MEMBER), topic.id, root.id, "heart");
    const again = await service.addReaction(actor("member", MEMBER), topic.id, root.id, "heart");
    expect(again).toEqual(first);
    expect(again.reactions).toEqual([{ type: "heart", count: 1, reactedByMe: true }]);
    expect(repo.reactions).toHaveLength(1);
    expect(reactionAudits(repo)).toHaveLength(1);

    const removed = await service.removeReaction(actor("member", MEMBER), topic.id, root.id, "heart");
    expect(removed).toEqual({ messageId: root.id, reactions: [] });
    const removedAgain = await service.removeReaction(
      actor("member", MEMBER),
      topic.id,
      root.id,
      "heart",
    );
    expect(removedAgain).toEqual({ messageId: root.id, reactions: [] });
    await service.removeReaction(actor("member", MEMBER), topic.id, root.id, "eyes");
    expect(repo.reactions).toHaveLength(0);
    const audits = reactionAudits(repo);
    expect(audits.map((row) => row.action)).toEqual([
      AuditAction.DISCUSSION_MESSAGE_REACTION_ADDED,
      AuditAction.DISCUSSION_MESSAGE_REACTION_REMOVED,
    ]);
    expect(audits[0]).toMatchObject({
      actorUserId: MEMBER,
      resourceType: "discussion_message",
      resourceId: root.id,
      metadata: { discussionId: topic.id, messageId: root.id, type: "heart" },
    });
  });

  it("one user holds several types; users share a type; reactedByMe is per caller", async () => {
    const { service } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Many" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    await service.addReaction(actor("member", MEMBER), topic.id, root.id, "thumbs_up");
    await service.addReaction(actor("member", MEMBER), topic.id, root.id, "laugh");
    const shared = await service.addReaction(actor("client", CLIENT), topic.id, root.id, "thumbs_up");
    expect(shared.reactions).toEqual([
      { type: "thumbs_up", count: 2, reactedByMe: true },
      { type: "laugh", count: 1, reactedByMe: false },
    ]);
    const asMember = await service.listMessages(actor("member", MEMBER), topic.id, { limit: 50 });
    expect(asMember.messages[0]?.reactions).toEqual([
      { type: "thumbs_up", count: 2, reactedByMe: true },
      { type: "laugh", count: 1, reactedByMe: true },
    ]);
    const asSecond = await service.listMessages(actor("member", SECOND), topic.id, { limit: 50 });
    expect(asSecond.messages[0]?.reactions).toEqual([
      { type: "thumbs_up", count: 2, reactedByMe: false },
      { type: "laugh", count: 1, reactedByMe: false },
    ]);
  });

  it("reactions appear on replies and on edited messages; reply audit carries parentMessageId", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Thread" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    const reply = await service.createReply(actor("member", MEMBER), topic.id, root.id, {
      body: "reply",
    });
    expect(reply.reactions).toEqual([]);
    await service.addReaction(actor("admin", ADMIN), topic.id, reply.id, "check");
    const replies = await service.listReplies(actor("admin", ADMIN), topic.id, root.id, {
      limit: 50,
    });
    expect(replies.messages[0]?.reactions).toEqual([
      { type: "check", count: 1, reactedByMe: true },
    ]);
    const top = await service.listMessages(actor("admin", ADMIN), topic.id, { limit: 50 });
    expect(top.messages[0]?.reactions).toEqual([]);
    const edited = await service.patchMessage(actor("member", MEMBER), topic.id, reply.id, {
      body: "edited",
    });
    expect(edited.reactions).toEqual([{ type: "check", count: 1, reactedByMe: false }]);
    expect(reactionAudits(repo)[0]?.metadata).toMatchObject({
      messageId: reply.id,
      parentMessageId: root.id,
      type: "check",
    });
  });

  it("does not bump Discussion.updatedAt, publish, or notify", async () => {
    const { service, repo, events, notifications } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Quiet" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    await service.subscribeMe(actor("member", MEMBER), topic.id);
    const updatedAt = (await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt;
    const added = events.added.length;
    const notified = events.notified.length;
    const notificationRows = notifications.rows.length;
    await service.addReaction(actor("client", CLIENT), topic.id, root.id, "celebrate");
    await service.addReaction(actor("member", MEMBER), topic.id, root.id, "celebrate");
    await service.removeReaction(actor("client", CLIENT), topic.id, root.id, "celebrate");
    expect((await repo.findDiscussion(ORG, PROJECT, topic.id))!.updatedAt).toEqual(updatedAt);
    expect(events.added).toHaveLength(added);
    expect(events.notified).toHaveLength(notified);
    expect(notifications.rows).toHaveLength(notificationRows);
  });

  it("archived topic blocks add and remove; trashed topic blocks both even for admin", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Frozen" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    await service.addReaction(actor("member", MEMBER), topic.id, root.id, "eyes");
    await service.archiveDiscussion(actor("admin", ADMIN), topic.id);
    await expect(
      service.addReaction(actor("member", MEMBER), topic.id, root.id, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_ARCHIVED, statusCode: 409 });
    await expect(
      service.removeReaction(actor("member", MEMBER), topic.id, root.id, "eyes"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_ARCHIVED, statusCode: 409 });
    const archivedList = await service.listMessages(actor("member", MEMBER), topic.id, {
      limit: 50,
    });
    expect(archivedList.messages[0]?.reactions).toEqual([
      { type: "eyes", count: 1, reactedByMe: true },
    ]);
    await service.trashDiscussion(actor("admin", ADMIN), topic.id);
    await expect(
      service.addReaction(actor("admin", ADMIN), topic.id, root.id, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_TRASHED, statusCode: 409 });
    await expect(
      service.removeReaction(actor("admin", ADMIN), topic.id, root.id, "eyes"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_TRASHED, statusCode: 409 });
    expect(repo.reactions).toHaveLength(1);
    expect(reactionAudits(repo)).toHaveLength(1);
  });

  it("private topic: non-participant 404; participant, client participant, admin/manager allowed; removed participant 404", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("member", MEMBER), {
      title: "Secret",
      visibility: "private",
      participantUserIds: [CLIENT],
    });
    const root = await service.createMessage(actor("member", MEMBER), topic.id, { body: "root" });
    await expect(
      service.addReaction(actor("member", SECOND), topic.id, root.id, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND, statusCode: 404 });
    await expect(
      service.removeReaction(actor("member", SECOND), topic.id, root.id, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND, statusCode: 404 });
    await service.addReaction(actor("client", CLIENT), topic.id, root.id, "heart");
    await service.addReaction(actor("admin", ADMIN), topic.id, root.id, "heart");
    const managerView = await service.addReaction(
      actor("manager", MANAGER),
      topic.id,
      root.id,
      "heart",
    );
    expect(managerView.reactions).toEqual([{ type: "heart", count: 3, reactedByMe: true }]);
    await service.removeParticipant(actor("member", MEMBER), topic.id, CLIENT);
    await expect(
      service.removeReaction(actor("client", CLIENT), topic.id, root.id, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND });
    expect(repo.reactions).toHaveLength(3);
  });

  it("forged, cross-topic, and project-hidden targets are rejected without writes", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Here" });
    const other = await service.createDiscussion(actor("admin", ADMIN), { title: "There" });
    const foreign = await service.createMessage(actor("admin", ADMIN), other.id, { body: "x" });
    await expect(
      service.addReaction(actor("member", MEMBER), topic.id, foreign.id, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, statusCode: 404 });
    await expect(
      service.addReaction(actor("member", MEMBER), topic.id, FORGED, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND });
    await expect(
      service.addReaction(actor("member", MEMBER), FORGED, foreign.id, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_NOT_FOUND });
    repo.projectMembers = repo.projectMembers.filter((m) => m.userId !== SECOND);
    await expect(
      service.addReaction(actor("member", SECOND), other.id, foreign.id, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NOT_FOUND });
    expect(repo.reactions).toHaveLength(0);
    expect(reactionAudits(repo)).toHaveLength(0);
  });

  it("maps a message deleted mid-request (FK P2003) to DISCUSSION_MESSAGE_NOT_FOUND", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Race" });
    const ghost: DiscussionMessageRecord = {
      id: FORGED,
      orgId: ORG,
      discussionId: topic.id,
      parentMessageId: null,
      authorId: ADMIN,
      body: "gone",
      createdAt: NOW,
      updatedAt: NOW,
      author: users[ADMIN]!,
    };
    repo.findMessage = async () => ghost;
    await expect(
      service.addReaction(actor("admin", ADMIN), topic.id, FORGED, "heart"),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND, statusCode: 404 });
    expect(reactionAudits(repo)).toHaveLength(0);
  });

  it("deleting a parent removes its replies' and its own reactions; deleting a reply leaves the parent's", async () => {
    const { service, repo } = setup();
    const topic = await service.createDiscussion(actor("admin", ADMIN), { title: "Cleanup" });
    const root = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "root" });
    const keep = await service.createMessage(actor("admin", ADMIN), topic.id, { body: "keep" });
    const r1 = await service.createReply(actor("member", MEMBER), topic.id, root.id, { body: "r1" });
    const r2 = await service.createReply(actor("member", MEMBER), topic.id, root.id, { body: "r2" });
    await service.addReaction(actor("member", MEMBER), topic.id, root.id, "heart");
    await service.addReaction(actor("client", CLIENT), topic.id, r1.id, "laugh");
    await service.addReaction(actor("admin", ADMIN), topic.id, r2.id, "check");
    await service.addReaction(actor("admin", ADMIN), topic.id, keep.id, "eyes");

    await service.deleteMessage(actor("member", MEMBER), topic.id, r1.id);
    expect(repo.reactions.map((row) => row.messageId).sort()).toEqual(
      [root.id, r2.id, keep.id].sort(),
    );
    await service.deleteMessage(actor("admin", ADMIN), topic.id, root.id);
    expect(repo.reactions.map((row) => row.messageId)).toEqual([keep.id]);
  });
});
