import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import { noopDiscussionEventPublisher } from "./discussions.events.js";
import type {
  DiscussionCategoryRecord,
  DiscussionLifecycle,
  DiscussionMessageRecord,
  DiscussionReactionType,
  DiscussionRecord,
  DiscussionsRepository,
  MemberRef,
  ProjectRef,
  ReactionChangeInput,
  ReactionCountRecord,
  UserRef,
} from "./discussions.repository.js";
import { registerDiscussionRoutes } from "./discussions.routes.js";
import { DiscussionsService, type DiscussionAttachmentDeps } from "./discussions.service.js";
import type { AuditWriteInput } from "../../lib/audit.js";
import type { ObjectStore } from "../../lib/object-store.js";
import type { DiscussionAttachmentRecord } from "./discussions.attachments.repository.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const ADMIN_A = "00000000-0000-4000-8000-000000000002";
const MEMBER_A = "00000000-0000-4000-8000-000000000003";
const ADMIN_B = "00000000-0000-4000-8000-000000000004";
const CLIENT_A = "00000000-0000-4000-8000-000000000006";
const PROJECT_A1 = "00000000-0000-4000-8000-000000000021";
const PROJECT_A2 = "00000000-0000-4000-8000-000000000023";
const PROJECT_B = "00000000-0000-4000-8000-000000000022";
const DISC_A = "00000000-0000-4000-8000-000000000071";
const DISC_B = "00000000-0000-4000-8000-000000000072";
const MSG_A = "00000000-0000-4000-8000-000000000081";
const MSG_B = "00000000-0000-4000-8000-000000000082";
const NOW = new Date("2026-09-25T12:00:00.000Z");

const names: Record<string, string> = {
  [ADMIN_A]: "Acme Admin",
  [MEMBER_A]: "Acme Member",
  [CLIENT_A]: "Acme Client",
  [ADMIN_B]: "Globex Admin",
};

class Store implements AuthRepository, OrgRepository, DiscussionsRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  projects: ProjectRef[] = [];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [];
  discussions: DiscussionRecord[] = [];
  messages: DiscussionMessageRecord[] = [];
  categories: DiscussionCategoryRecord[] = [];
  participants: { id: string; orgId: string; discussionId: string; userId: string; createdAt: Date }[] =
    [];
  subscribers: { id: string; orgId: string; discussionId: string; userId: string; createdAt: Date }[] =
    [];
  reactions: {
    orgId: string;
    discussionId: string;
    messageId: string;
    userId: string;
    type: DiscussionReactionType;
  }[] = [];
  seq = 90;

  async findUserByEmail(email: string) {
    return this.users.find((user) => user.email.toLowerCase() === email.toLowerCase()) ?? null;
  }
  async findUserById(id: string) {
    return this.users.find((user) => user.id === id) ?? null;
  }
  async createRefreshToken(): Promise<void> {}
  async findRefreshTokenByHash() {
    return null;
  }
  async rotateRefreshToken(): Promise<void> {}
  async revokeRefreshToken(): Promise<void> {}
  async createPasswordResetToken(): Promise<void> {}
  async findPasswordResetByHash() {
    return null;
  }
  async completePasswordReset(): Promise<void> {}
  async findOrgById(id: string) {
    return this.orgs.find((org) => org.id === id) ?? null;
  }
  async findOrgBySlug() {
    return null;
  }
  async listOrgsByIds(ids: string[]) {
    return this.orgs.filter((org) => ids.includes(org.id));
  }
  async listMembersPage(orgId: string, query: { limit: number; offset: number; q: string }) {
    const all = this.members.filter((row) => row.orgId === orgId);
    void query.q;
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listMembersForExport(orgId: string, _q: string, max: number) {
    return this.members.filter((row) => row.orgId === orgId).slice(0, max);
  }
  async findMember(orgId: string, userId: string) {
    const row = this.members.find((member) => member.orgId === orgId && member.userId === userId);
    return row
      ? { orgId: row.orgId, userId: row.userId, role: row.role, disabledAt: row.disabledAt }
      : null;
  }
  async findPendingInvite() {
    return null;
  }
  async findInviteByTokenHash() {
    return null;
  }
  async listInvitesPage() {
    return { rows: [] as never[], total: 0 };
  }
  async createOrgWithInvite(): Promise<never> {
    throw new Error("unused");
  }
  async createInvite(): Promise<never> {
    throw new Error("unused");
  }
  async writeAuditLog(): Promise<void> {}
  async acceptInvite(): Promise<never> {
    throw new Error("unused");
  }
  async countActiveAdmins() {
    return 1;
  }
  async setMemberDisabledAt(): Promise<never> {
    throw new Error("unused");
  }

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
    const row = this.projectMembers.find(
      (m) => m.orgId === orgId && m.projectId === projectId && m.userId === userId,
    );
    return row ? ({ userId: row.userId, role: row.role } satisfies MemberRef) : null;
  }
  async findMentionableUsers(orgId: string, projectId: string, userIds: string[]) {
    return userIds
      .filter((id) =>
        this.projectMembers.some(
          (m) => m.orgId === orgId && m.projectId === projectId && m.userId === id,
        ),
      )
      .map((id) => {
        const user = this.users.find((u) => u.id === id);
        return {
          id,
          name: user?.name ?? "User",
          email: user?.email ?? `${id}@example.com`,
        };
      });
  }
  private eligible(orgId: string, projectId: string, userId: string) {
    const user = this.users.find((row) => row.id === userId);
    if (!user || user.deletedAt) return false;
    const member = this.members.find((row) => row.orgId === orgId && row.userId === userId);
    if (!member || member.disabledAt) return false;
    return this.projectMembers.some(
      (row) => row.orgId === orgId && row.projectId === projectId && row.userId === userId,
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
          (row.visibility ?? "public") !== "private" ||
          this.participants.some(
            (p) => p.discussionId === row.id && p.userId === input.viewerUserId,
          ),
      );
    }
    rows.sort(
      (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
    );
    if (input.cursorUpdatedAt && input.cursorId) {
      rows = rows.filter(
        (row) =>
          row.updatedAt.getTime() < input.cursorUpdatedAt!.getTime() ||
          (row.updatedAt.getTime() === input.cursorUpdatedAt!.getTime() &&
            row.id < input.cursorId!),
      );
    }
    return rows.slice(0, input.limit);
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
      id: `00000000-0000-4000-8000-0000000004${String(++this.seq).padStart(2, "0")}`,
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
      createdBy: { id: input.createdByUserId, name: names[input.createdByUserId] ?? "User" },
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
    void input.audit;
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
    let rows = this.messages.filter(
      (row) =>
        row.orgId === input.orgId &&
        row.discussionId === input.discussionId &&
        row.parentMessageId === input.parentMessageId,
    );
    rows.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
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
    const row: DiscussionMessageRecord = {
      id: `00000000-0000-4000-8000-0000000005${String(++this.seq).padStart(2, "0")}`,
      orgId: input.orgId,
      discussionId: input.discussionId,
      parentMessageId: input.parentMessageId ?? null,
      authorId: input.authorId,
      body: input.body,
      createdAt: NOW,
      updatedAt: NOW,
      author: { id: input.authorId, name: names[input.authorId] ?? "User" },
    };
    this.messages.push(row);
    const topic = this.discussions.find((d) => d.id === input.discussionId);
    if (topic) {
      topic.updatedAt = NOW;
      topic.messageCount += 1;
    }
    await this.ensureSubscriber({
      orgId: input.orgId,
      discussionId: input.discussionId,
      userId: input.authorId,
    });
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
    return row;
  }
  async deleteMessage(
    orgId: string,
    discussionId: string,
    messageId: string,
    _audit?: AuditWriteInput,
  ) {
    void _audit;
    const idx = this.messages.findIndex(
      (row) => row.id === messageId && row.orgId === orgId && row.discussionId === discussionId,
    );
    if (idx < 0) return false;
    this.messages = this.messages.filter(
      (row) => row.id !== messageId && row.parentMessageId !== messageId,
    );
    const remaining = new Set(this.messages.map((row) => row.id));
    this.reactions = this.reactions.filter((row) => remaining.has(row.messageId));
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
    return (row: Store["reactions"][number]) =>
      row.orgId === input.orgId &&
      row.discussionId === input.discussionId &&
      row.messageId === input.messageId &&
      row.userId === input.userId &&
      row.type === input.type;
  }
  async addReaction(input: ReactionChangeInput) {
    if (this.reactions.some(this.sameReaction(input))) return false;
    this.reactions.push({
      orgId: input.orgId,
      discussionId: input.discussionId,
      messageId: input.messageId,
      userId: input.userId,
      type: input.type,
    });
    return true;
  }
  async removeReaction(input: ReactionChangeInput) {
    const before = this.reactions.length;
    const match = this.sameReaction(input);
    this.reactions = this.reactions.filter((row) => !match(row));
    return this.reactions.length < before;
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
    void input.audit;
    const row: DiscussionCategoryRecord = {
      id: `00000000-0000-4000-8000-0000000006${String(++this.seq).padStart(2, "0")}`,
      orgId: input.orgId,
      projectId: input.projectId,
      name: input.name,
      color: input.color,
      position: input.position,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.categories.push(row);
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
    void input.audit;
    const row = await this.findCategory(input.orgId, input.projectId, input.categoryId);
    if (!row) return null;
    if (input.name !== undefined) row.name = input.name;
    if (input.color !== undefined) row.color = input.color;
    if (input.position !== undefined) row.position = input.position;
    return row;
  }
  async deleteCategory(
    orgId: string,
    projectId: string,
    categoryId: string,
    audit?: AuditWriteInput,
  ) {
    void audit;
    const idx = this.categories.findIndex(
      (c) => c.id === categoryId && c.orgId === orgId && c.projectId === projectId,
    );
    if (idx < 0) return false;
    this.categories.splice(idx, 1);
    for (const d of this.discussions) {
      if (d.categoryId === categoryId) {
        d.categoryId = null;
        d.category = null;
      }
    }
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
      id: `00000000-0000-4000-8000-0000000006${String(++this.seq).padStart(2, "0")}`,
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
          this.projectMembers.some(
            (m) => m.orgId === orgId && m.projectId === projectId && m.userId === s.userId,
          ),
      )
      .map((s) => ({
        ...s,
        user: { id: s.userId, name: names[s.userId] ?? "User" },
      }));
  }
  async findNotifiableSubscribers(
    orgId: string,
    projectId: string,
    discussionId: string,
    excludeUserIds: string[] = [],
  ) {
    const exclude = new Set(excludeUserIds);
    return this.subscribers
      .filter(
        (s) =>
          s.orgId === orgId &&
          s.discussionId === discussionId &&
          !exclude.has(s.userId) &&
          this.projectMembers.some(
            (m) => m.orgId === orgId && m.projectId === projectId && m.userId === s.userId,
          ),
      )
      .map((s) => ({
        id: s.userId,
        name: names[s.userId] ?? "User",
        email: `${s.userId}@example.com`,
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
    return this.members
      .filter(
        (m) =>
          m.orgId === orgId &&
          !m.disabledAt &&
          (m.role === "admin" || m.role === "manager") &&
          !this.users.find((u) => u.id === m.userId)?.deletedAt,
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
        user: { id: p.userId, name: names[p.userId] ?? "User" },
      }));
  }
  async addParticipants(input: { orgId: string; discussionId: string; userIds: string[] }) {
    let added = 0;
    for (const userId of input.userIds) {
      if (
        this.participants.some(
          (p) => p.orgId === input.orgId && p.discussionId === input.discussionId && p.userId === userId,
        )
      ) {
        continue;
      }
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

function seedUser(id: string, email: string, name: string, orgId: string, role: OrgRole): AuthUserRecord {
  return {
    id,
    email,
    name,
    timezone: "UTC",
    passwordHash: "hashed",
    deletedAt: null,
    isPlatformSuperAdmin: false,
    orgs: [{ orgId, role }],
  };
}

function userRef(id: string): UserRef {
  return { id, name: names[id] ?? "User" };
}

async function createHarness(attachments?: DiscussionAttachmentDeps) {
  const store = new Store();
  store.orgs.push(
    { id: ORG_A, name: "Acme", slug: "acme", deletedAt: null },
    { id: ORG_B, name: "Globex", slug: "globex", deletedAt: null },
  );
  const adminA = seedUser(ADMIN_A, "admin-a@acme.example", "Acme Admin", ORG_A, "admin");
  const memberA = seedUser(MEMBER_A, "member-a@acme.example", "Acme Member", ORG_A, "member");
  const clientA = seedUser(CLIENT_A, "client-a@acme.example", "Acme Client", ORG_A, "client");
  const adminB = seedUser(ADMIN_B, "admin-b@globex.example", "Globex Admin", ORG_B, "admin");
  store.users.push(adminA, memberA, clientA, adminB);
  store.members.push(
    { orgId: ORG_A, userId: ADMIN_A, role: "admin", email: adminA.email, name: adminA.name, disabledAt: null },
    { orgId: ORG_A, userId: MEMBER_A, role: "member", email: memberA.email, name: memberA.name, disabledAt: null },
    { orgId: ORG_A, userId: CLIENT_A, role: "client", email: clientA.email, name: clientA.name, disabledAt: null },
    { orgId: ORG_B, userId: ADMIN_B, role: "admin", email: adminB.email, name: adminB.name, disabledAt: null },
  );
  store.projects.push(
    { id: PROJECT_A1, orgId: ORG_A, name: "A1" },
    { id: PROJECT_A2, orgId: ORG_A, name: "A2" },
    { id: PROJECT_B, orgId: ORG_B, name: "B" },
  );
  store.projectMembers.push(
    { orgId: ORG_A, projectId: PROJECT_A1, userId: ADMIN_A, role: "admin" },
    { orgId: ORG_A, projectId: PROJECT_A1, userId: MEMBER_A, role: "member" },
    { orgId: ORG_A, projectId: PROJECT_A1, userId: CLIENT_A, role: "client" },
    { orgId: ORG_B, projectId: PROJECT_B, userId: ADMIN_B, role: "admin" },
  );
  store.discussions.push(
    {
      id: DISC_A,
      orgId: ORG_A,
      projectId: PROJECT_A1,
      title: "Acme topic",
      visibility: "public",
      categoryId: null,
      createdByUserId: ADMIN_A,
      archivedAt: null,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      messageCount: 1,
      participantCount: 0,
      createdBy: userRef(ADMIN_A),
      category: null,
    },
    {
      id: DISC_B,
      orgId: ORG_B,
      projectId: PROJECT_B,
      title: "Globex secret",
      visibility: "public",
      categoryId: null,
      createdByUserId: ADMIN_B,
      archivedAt: null,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      messageCount: 1,
      participantCount: 0,
      createdBy: userRef(ADMIN_B),
      category: null,
    },
  );
  store.messages.push(
    {
      id: MSG_A,
      orgId: ORG_A,
      discussionId: DISC_A,
      parentMessageId: null,
      authorId: CLIENT_A,
      body: "Acme note",
      createdAt: NOW,
      updatedAt: NOW,
      author: userRef(CLIENT_A),
    },
    {
      id: MSG_B,
      orgId: ORG_B,
      discussionId: DISC_B,
      parentMessageId: null,
      authorId: ADMIN_B,
      body: "Globex secret message",
      createdAt: NOW,
      updatedAt: NOW,
      author: userRef(ADMIN_B),
    },
  );

  const jwt = createJwtSigner("discussions-isolation-secret", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerDiscussionRoutes(
    app,
    new DiscussionsService(
      store,
      noopDiscussionEventPublisher,
      { now: () => NOW },
      undefined,
      attachments,
    ),
    guards,
  );
  const token = async (user: AuthUserRecord) =>
    jwt.signAccessToken({
      sub: user.id,
      orgId: user.orgs[0].orgId,
      isPlatformSuperAdmin: false,
    });
  return {
    app,
    tokenA: await token(adminA),
    tokenMember: await token(memberA),
    tokenClient: await token(clientA),
    tokenB: await token(adminB),
  };
}

function url(orgId: string, projectId: string, discussionId?: string, messageId?: string) {
  let path = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
  if (discussionId) path += `/${discussionId}`;
  if (messageId) path += `/messages/${messageId}`;
  else if (discussionId && messageId === undefined) {
    /* get topic */
  }
  return path;
}

function messagesUrl(orgId: string, projectId: string, discussionId: string, messageId?: string) {
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/messages`;
  return messageId ? `${base}/${messageId}` : base;
}

describe("discussions tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    await harness?.app.close();
  });

  it("Org A cannot list or open Org B discussion", async () => {
    harness = await createHarness();
    const list = await harness.app.inject({
      method: "GET",
      url: url(ORG_B, PROJECT_B),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(list.statusCode).toBe(403);
    const get = await harness.app.inject({
      method: "GET",
      url: url(ORG_A, PROJECT_A1, DISC_B),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(get.statusCode).toBe(404);
    expect(get.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);
  });

  it("Org B admin cannot read Acme messages even with guessed ids", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: messagesUrl(ORG_A, PROJECT_A1, DISC_A),
      headers: { authorization: `Bearer ${harness.tokenB}` },
    });
    expect([403, 404]).toContain(res.statusCode);
  });

  it("member without project membership gets PROJECT_NOT_FOUND on A2", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: url(ORG_A, PROJECT_A2),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error?.code).toBe(ErrorCode.PROJECT_NOT_FOUND);
  });

  it("admin can see project without membership; client can post on A1", async () => {
    harness = await createHarness();
    const list = await harness.app.inject({
      method: "GET",
      url: url(ORG_A, PROJECT_A2),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(list.statusCode).toBe(200);
    const post = await harness.app.inject({
      method: "POST",
      url: messagesUrl(ORG_A, PROJECT_A1, DISC_A),
      headers: {
        authorization: `Bearer ${harness.tokenClient}`,
        "content-type": "application/json",
      },
      payload: { body: "Client reply" },
    });
    expect(post.statusCode).toBe(201);
  });

  it("member cannot patch another user's message; admin can", async () => {
    harness = await createHarness();
    const denied = await harness.app.inject({
      method: "PATCH",
      url: messagesUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A),
      headers: {
        authorization: `Bearer ${harness.tokenMember}`,
        "content-type": "application/json",
      },
      payload: { body: "hijack" },
    });
    expect(denied.statusCode).toBe(403);
    const ok = await harness.app.inject({
      method: "PATCH",
      url: messagesUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A),
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "content-type": "application/json",
      },
      payload: { body: "moderated" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.body).toBe("moderated");
  });

  it("cross-project discussion id under wrong project is DISCUSSION_NOT_FOUND", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: url(ORG_A, PROJECT_A2, DISC_A),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);
  });

  it("member cannot archive or trash; admin can trash and member cannot see trashed", async () => {
    harness = await createHarness();
    const denied = await harness.app.inject({
      method: "POST",
      url: `${url(ORG_A, PROJECT_A1, DISC_A)}/archive`,
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(denied.statusCode).toBe(403);

    const trash = await harness.app.inject({
      method: "POST",
      url: `${url(ORG_A, PROJECT_A1, DISC_A)}/trash`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(trash.statusCode).toBe(200);

    const memberGet = await harness.app.inject({
      method: "GET",
      url: url(ORG_A, PROJECT_A1, DISC_A),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(memberGet.statusCode).toBe(404);
    expect(memberGet.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);

    const adminList = await harness.app.inject({
      method: "GET",
      url: `${url(ORG_A, PROJECT_A1)}?lifecycle=trashed`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(adminList.statusCode).toBe(200);
    expect(adminList.json().data.discussions.some((d: { id: string }) => d.id === DISC_A)).toBe(
      true,
    );
  });

  it("forged category from other project is DISCUSSION_CATEGORY_NOT_FOUND", async () => {
    harness = await createHarness();
    const createCat = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/discussion-categories`,
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "content-type": "application/json",
      },
      payload: { name: "General" },
    });
    expect(createCat.statusCode).toBe(201);
    const categoryId = createCat.json().data.id as string;

    const forged = await harness.app.inject({
      method: "POST",
      url: url(ORG_A, PROJECT_A2),
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "content-type": "application/json",
      },
      payload: { title: "Wrong project category", categoryId },
    });
    expect(forged.statusCode).toBe(404);
    expect(forged.json().error?.code).toBe(ErrorCode.DISCUSSION_CATEGORY_NOT_FOUND);
  });

  it("cross-org forged discussion subscriber routes do not leak", async () => {
    harness = await createHarness();
    const cross = await harness.app.inject({
      method: "GET",
      url: `${url(ORG_A, PROJECT_A1)}/${DISC_B}/subscribers`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(cross.statusCode).toBe(404);
    expect(cross.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);

    const crossOrg = await harness.app.inject({
      method: "POST",
      url: `${url(ORG_B, PROJECT_B)}/${DISC_A}/subscribers/me`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect([403, 404]).toContain(crossOrg.statusCode);

    const forged = await harness.app.inject({
      method: "POST",
      url: `${url(ORG_A, PROJECT_A1)}/00000000-0000-4000-8000-000000009999/subscribers/me`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(forged.statusCode).toBe(404);
  });

  it("member can subscribe/list on visible topic; client too", async () => {
    harness = await createHarness();
    const sub = await harness.app.inject({
      method: "POST",
      url: `${url(ORG_A, PROJECT_A1)}/${DISC_A}/subscribers/me`,
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(sub.statusCode).toBe(200);
    expect(sub.json().data.subscribed).toBe(true);

    const list = await harness.app.inject({
      method: "GET",
      url: `${url(ORG_A, PROJECT_A1)}/${DISC_A}/subscribers`,
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.subscribers.some((s: { userId: string }) => s.userId === MEMBER_A)).toBe(
      true,
    );

    const clientSub = await harness.app.inject({
      method: "POST",
      url: `${url(ORG_A, PROJECT_A1)}/${DISC_A}/subscribers/me`,
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(clientSub.statusCode).toBe(200);
  });

  it("D: private topic is 403 across orgs, visible to its creator and org admin, 404 when forged", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: url(ORG_A, PROJECT_A1),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
      payload: {
        title: "Private",
        visibility: "private",
        participantUserIds: [CLIENT_A],
      },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id as string;
    expect(created.json().data.participantCount).toBe(2);

    const outsider = await harness.app.inject({
      method: "GET",
      url: `${url(ORG_A, PROJECT_A1)}/${id}`,
      headers: { authorization: `Bearer ${harness.tokenB}` },
    });
    expect(outsider.statusCode).toBe(403);

    const hidden = await harness.app.inject({
      method: "GET",
      url: `${url(ORG_A, PROJECT_A1)}/${id}`,
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(hidden.statusCode).toBe(200);

    const adminSees = await harness.app.inject({
      method: "GET",
      url: `${url(ORG_A, PROJECT_A1)}/${id}`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(adminSees.statusCode).toBe(200);
    expect(adminSees.json().data.visibility).toBe("private");

    const forged = await harness.app.inject({
      method: "GET",
      url: `${url(ORG_A, PROJECT_A1)}/00000000-0000-4000-8000-000000009999`,
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(forged.statusCode).toBe(404);
  });

  function repliesUrl(orgId: string, projectId: string, discussionId: string, messageId: string) {
    return `${messagesUrl(orgId, projectId, discussionId, messageId)}/replies`;
  }

  it("replies are 403 across orgs in both directions", async () => {
    harness = await createHarness();
    const intoA = await harness.app.inject({
      method: "GET",
      url: repliesUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A),
      headers: { authorization: `Bearer ${harness.tokenB}` },
    });
    expect(intoA.statusCode).toBe(403);
    const postIntoA = await harness.app.inject({
      method: "POST",
      url: repliesUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A),
      headers: { authorization: `Bearer ${harness.tokenB}` },
      payload: { body: "leak" },
    });
    expect(postIntoA.statusCode).toBe(403);
    const intoB = await harness.app.inject({
      method: "POST",
      url: repliesUrl(ORG_B, PROJECT_B, DISC_B, MSG_B),
      headers: { authorization: `Bearer ${harness.tokenA}` },
      payload: { body: "leak" },
    });
    expect(intoB.statusCode).toBe(403);
  });

  it("another org's message id as parent under own topic is DISCUSSION_MESSAGE_NOT_FOUND", async () => {
    harness = await createHarness();
    const post = await harness.app.inject({
      method: "POST",
      url: repliesUrl(ORG_A, PROJECT_A1, DISC_A, MSG_B),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
      payload: { body: "forged parent" },
    });
    expect(post.statusCode).toBe(404);
    expect(post.json().error?.code).toBe(ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND);
    const list = await harness.app.inject({
      method: "GET",
      url: repliesUrl(ORG_A, PROJECT_A1, DISC_A, MSG_B),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(list.statusCode).toBe(404);
    expect(list.json().error?.code).toBe(ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND);
    const wrongProject = await harness.app.inject({
      method: "GET",
      url: repliesUrl(ORG_A, PROJECT_A2, DISC_A, MSG_A),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(wrongProject.statusCode).toBe(404);
    expect(wrongProject.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);
  });

  it("client replies; reply-to-reply is 400; top-level list excludes replies; body parentMessageId rejected", async () => {
    harness = await createHarness();
    const reply = await harness.app.inject({
      method: "POST",
      url: repliesUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
      payload: { body: "client reply" },
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json().data.parentMessageId).toBe(MSG_A);
    const replyId = reply.json().data.id as string;

    const nested = await harness.app.inject({
      method: "POST",
      url: repliesUrl(ORG_A, PROJECT_A1, DISC_A, replyId),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
      payload: { body: "too deep" },
    });
    expect(nested.statusCode).toBe(400);
    expect(nested.json().error?.code).toBe(ErrorCode.DISCUSSION_REPLY_NESTING);

    const top = await harness.app.inject({
      method: "GET",
      url: messagesUrl(ORG_A, PROJECT_A1, DISC_A),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(top.statusCode).toBe(200);
    const messages = top.json().data.messages as { id: string; replyCount: number }[];
    expect(messages.map((m) => m.id)).toEqual([MSG_A]);
    expect(messages[0]?.replyCount).toBe(1);

    const smuggled = await harness.app.inject({
      method: "POST",
      url: messagesUrl(ORG_A, PROJECT_A1, DISC_A),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
      payload: { body: "sneaky", parentMessageId: MSG_A },
    });
    expect(smuggled.statusCode).toBe(400);
  });

  it("private topic replies are 404 for a non-participant member and allowed for participant + admin", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: url(ORG_A, PROJECT_A1),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
      payload: { title: "Private threads", visibility: "private", participantUserIds: [] },
    });
    expect(created.statusCode).toBe(201);
    const topicId = created.json().data.id as string;
    const root = await harness.app.inject({
      method: "POST",
      url: messagesUrl(ORG_A, PROJECT_A1, topicId),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
      payload: { body: "root" },
    });
    expect(root.statusCode).toBe(201);
    const rootId = root.json().data.id as string;

    const hiddenList = await harness.app.inject({
      method: "GET",
      url: repliesUrl(ORG_A, PROJECT_A1, topicId, rootId),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(hiddenList.statusCode).toBe(404);
    expect(hiddenList.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);
    const hiddenPost = await harness.app.inject({
      method: "POST",
      url: repliesUrl(ORG_A, PROJECT_A1, topicId, rootId),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
      payload: { body: "sneak" },
    });
    expect(hiddenPost.statusCode).toBe(404);
    expect(hiddenPost.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);

    const adminReply = await harness.app.inject({
      method: "POST",
      url: repliesUrl(ORG_A, PROJECT_A1, topicId, rootId),
      headers: { authorization: `Bearer ${harness.tokenA}` },
      payload: { body: "admin moderates" },
    });
    expect(adminReply.statusCode).toBe(201);
    const participantList = await harness.app.inject({
      method: "GET",
      url: repliesUrl(ORG_A, PROJECT_A1, topicId, rootId),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(participantList.statusCode).toBe(200);
    expect(participantList.json().data.messages).toHaveLength(1);
  });

  function reactionUrl(
    orgId: string,
    projectId: string,
    discussionId: string,
    messageId: string,
    type: string,
  ) {
    return `${messagesUrl(orgId, projectId, discussionId, messageId)}/reactions/${type}`;
  }

  it("reactions are 403 across orgs in both directions and leave no rows", async () => {
    harness = await createHarness();
    for (const method of ["PUT", "DELETE"] as const) {
      const intoA = await harness.app.inject({
        method,
        url: reactionUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A, "heart"),
        headers: { authorization: `Bearer ${harness.tokenB}` },
      });
      expect(intoA.statusCode).toBe(403);
      const intoB = await harness.app.inject({
        method,
        url: reactionUrl(ORG_B, PROJECT_B, DISC_B, MSG_B, "heart"),
        headers: { authorization: `Bearer ${harness.tokenA}` },
      });
      expect(intoB.statusCode).toBe(403);
    }
    const list = await harness.app.inject({
      method: "GET",
      url: messagesUrl(ORG_A, PROJECT_A1, DISC_A),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(list.json().data.messages[0].reactions).toEqual([]);
  });

  it("forged message, wrong project, and unknown type are rejected", async () => {
    harness = await createHarness();
    const foreign = await harness.app.inject({
      method: "PUT",
      url: reactionUrl(ORG_A, PROJECT_A1, DISC_A, MSG_B, "heart"),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json().error?.code).toBe(ErrorCode.DISCUSSION_MESSAGE_NOT_FOUND);
    const wrongProject = await harness.app.inject({
      method: "PUT",
      url: reactionUrl(ORG_A, PROJECT_A2, DISC_A, MSG_A, "heart"),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(wrongProject.statusCode).toBe(404);
    expect(wrongProject.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);
    for (const type of ["smile", encodeURIComponent("👍")]) {
      const bad = await harness.app.inject({
        method: "PUT",
        url: reactionUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A, type),
        headers: { authorization: `Bearer ${harness.tokenMember}` },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error?.code).toBe(ErrorCode.VALIDATION_ERROR);
    }
  });

  it("client reacts over HTTP with no body; summary is { messageId, reactions } with per-caller reactedByMe", async () => {
    harness = await createHarness();
    const put = await harness.app.inject({
      method: "PUT",
      url: reactionUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A, "thumbs_up"),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().data).toEqual({
      messageId: MSG_A,
      reactions: [{ type: "thumbs_up", count: 1, reactedByMe: true }],
    });
    const repeat = await harness.app.inject({
      method: "PUT",
      url: reactionUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A, "thumbs_up"),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(repeat.json().data.reactions).toEqual([
      { type: "thumbs_up", count: 1, reactedByMe: true },
    ]);
    const memberView = await harness.app.inject({
      method: "GET",
      url: messagesUrl(ORG_A, PROJECT_A1, DISC_A),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(memberView.json().data.messages[0].reactions).toEqual([
      { type: "thumbs_up", count: 1, reactedByMe: false },
    ]);
    const del = await harness.app.inject({
      method: "DELETE",
      url: reactionUrl(ORG_A, PROJECT_A1, DISC_A, MSG_A, "thumbs_up"),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().data.reactions).toEqual([
      { type: "thumbs_up", count: 1, reactedByMe: false },
    ]);
  });

  it("private topic reactions are 404 for a non-participant member; participant and admin allowed; archived is 409", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: url(ORG_A, PROJECT_A1),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
      payload: { title: "Private reactions", visibility: "private", participantUserIds: [] },
    });
    const topicId = created.json().data.id as string;
    const root = await harness.app.inject({
      method: "POST",
      url: messagesUrl(ORG_A, PROJECT_A1, topicId),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
      payload: { body: "root" },
    });
    const rootId = root.json().data.id as string;
    for (const method of ["PUT", "DELETE"] as const) {
      const hidden = await harness.app.inject({
        method,
        url: reactionUrl(ORG_A, PROJECT_A1, topicId, rootId, "eyes"),
        headers: { authorization: `Bearer ${harness.tokenMember}` },
      });
      expect(hidden.statusCode).toBe(404);
      expect(hidden.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);
    }
    const participant = await harness.app.inject({
      method: "PUT",
      url: reactionUrl(ORG_A, PROJECT_A1, topicId, rootId, "eyes"),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(participant.statusCode).toBe(200);
    const admin = await harness.app.inject({
      method: "PUT",
      url: reactionUrl(ORG_A, PROJECT_A1, topicId, rootId, "eyes"),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(admin.json().data.reactions).toEqual([{ type: "eyes", count: 2, reactedByMe: true }]);

    const archive = await harness.app.inject({
      method: "POST",
      url: `${url(ORG_A, PROJECT_A1, topicId)}/archive`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(archive.statusCode).toBe(200);
    for (const method of ["PUT", "DELETE"] as const) {
      const frozen = await harness.app.inject({
        method,
        url: reactionUrl(ORG_A, PROJECT_A1, topicId, rootId, "eyes"),
        headers: { authorization: `Bearer ${harness.tokenClient}` },
      });
      expect(frozen.statusCode).toBe(409);
      expect(frozen.json().error?.code).toBe(ErrorCode.DISCUSSION_ARCHIVED);
    }
  });
});

const ATT_A = "00000000-0000-4000-8000-0000000000a1";
const ATT_B = "00000000-0000-4000-8000-0000000000b1";

function attachmentRow(id: string, orgId: string, projectId: string, discussionId: string, messageId: string) {
  return {
    id,
    orgId,
    projectId,
    discussionId,
    messageId,
    uploadedByUserId: orgId === ORG_A ? CLIENT_A : ADMIN_B,
    r2Key: `orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/attachments/${id}/secret.png`,
    originalFilename: "secret.png",
    contentType: "image/png",
    byteSize: 64,
    version: 1,
    approvalStatus: "pending",
    proofRootId: null,
    createdAt: NOW,
    updatedAt: NOW,
  } satisfies DiscussionAttachmentRecord;
}

function attachmentDeps() {
  const rows: DiscussionAttachmentRecord[] = [
    attachmentRow(ATT_A, ORG_A, PROJECT_A1, DISC_A, MSG_A),
    attachmentRow(ATT_B, ORG_B, PROJECT_B, DISC_B, MSG_B),
  ];
  const deleted: string[] = [];
  const presignedGets: string[] = [];
  const store: ObjectStore = {
    async presignPut(input) {
      return `https://minio.test/${input.key}?sig=put`;
    },
    async presignGet(input) {
      presignedGets.push(input.key);
      return `https://minio.test/${input.key}?sig=get`;
    },
    async head() {
      return null;
    },
    async get() {
      return null;
    },
    async getRange() {
      return null;
    },
    async delete(key) {
      deleted.push(key);
    },
  };
  const deps: DiscussionAttachmentDeps = {
    store,
    ids: { uuid: () => "00000000-0000-4000-8000-0000000000c1" },
    config: { r2PresignPutExpiresIn: "15m", r2PresignGetExpiresIn: "5m" },
    repo: {
      async findAttachment(orgId, discussionId, id) {
        return rows.find((r) => r.id === id && r.orgId === orgId && r.discussionId === discussionId) ?? null;
      },
      async createAttachment() {
        throw new Error("not expected");
      },
      async listForMessages(orgId, discussionId, messageIds) {
        return rows.filter(
          (r) => r.orgId === orgId && r.discussionId === discussionId && r.messageId && messageIds.includes(r.messageId),
        );
      },
      async listLinkedByIds(orgId, discussionId, ids) {
        return rows.filter((r) => r.orgId === orgId && r.discussionId === discussionId && ids.includes(r.id));
      },
      async listForMessageTree() {
        return [];
      },
      async deleteAttachment() {
        throw new Error("not expected");
      },
      async deleteAttachmentFamily() {
        throw new Error("not expected");
      },
    },
  };
  return { deps, deleted, presignedGets };
}

function attachmentsUrl(orgId: string, projectId: string, discussionId: string, suffix = "") {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/attachments${suffix}`;
}

describe("discussion attachments tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    await harness?.app.close();
  });

  it("Org A cannot initiate, list URLs, download or delete in Org B", async () => {
    const { deps, deleted, presignedGets } = attachmentDeps();
    harness = await createHarness(deps);
    const auth = { authorization: `Bearer ${harness.tokenA}` };
    const attempts = [
      harness.app.inject({
        method: "POST",
        url: attachmentsUrl(ORG_B, PROJECT_B, DISC_B, "/uploads"),
        headers: auth,
        payload: { filename: "x.png", contentType: "image/png", byteSize: 64 },
      }),
      harness.app.inject({ method: "GET", url: attachmentsUrl(ORG_B, PROJECT_B, DISC_B, `/urls?ids=${ATT_B}`), headers: auth }),
      harness.app.inject({ method: "GET", url: attachmentsUrl(ORG_B, PROJECT_B, DISC_B, `/${ATT_B}/download`), headers: auth }),
      harness.app.inject({
        method: "GET",
        url: attachmentsUrl(ORG_B, PROJECT_B, DISC_B, `/${ATT_B}/download?disposition=attachment`),
        headers: auth,
      }),
      harness.app.inject({ method: "DELETE", url: attachmentsUrl(ORG_B, PROJECT_B, DISC_B, `/${ATT_B}`), headers: auth }),
    ];
    for (const res of await Promise.all(attempts)) {
      expect(res.statusCode).toBe(403);
      expect(res.body).not.toContain("secret.png");
      expect(res.body).not.toContain("minio.test");
    }
    expect(presignedGets).toEqual([]);
    expect(deleted).toEqual([]);
  });

  it("Org B guessing an Org A attachment id inside its own topic gets nothing", async () => {
    const { deps, presignedGets } = attachmentDeps();
    harness = await createHarness(deps);
    const auth = { authorization: `Bearer ${harness.tokenB}` };
    const download = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_B, PROJECT_B, DISC_B, `/${ATT_A}/download`),
      headers: auth,
    });
    expect(download.statusCode).toBe(404);
    expect(download.json().error?.code).toBe(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND);
    const urls = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_B, PROJECT_B, DISC_B, `/urls?ids=${ATT_A},${ATT_B}`),
      headers: auth,
    });
    expect(urls.statusCode).toBe(200);
    expect(urls.json().data.urls.map((u: { id: string }) => u.id)).toEqual([ATT_B]);
    expect(presignedGets.every((key) => key.startsWith(`orgs/${ORG_B}/`))).toBe(true);
  });

  it("an Org A topic cannot be reached through another Org A project", async () => {
    const { deps } = attachmentDeps();
    harness = await createHarness(deps);
    const res = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_A, PROJECT_A2, DISC_A, `/${ATT_A}/download`),
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error?.code).toBe(ErrorCode.DISCUSSION_NOT_FOUND);
  });

  it("message lists carry attachment metadata but never the storage key", async () => {
    const { deps } = attachmentDeps();
    harness = await createHarness(deps);
    const res = await harness.app.inject({
      method: "GET",
      url: messagesUrl(ORG_A, PROJECT_A1, DISC_A),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(res.statusCode).toBe(200);
    const [message] = res.json().data.messages;
    expect(message.attachments).toEqual([
      expect.objectContaining({ id: ATT_A, originalFilename: "secret.png", contentType: "image/png" }),
    ]);
    expect(res.body).not.toContain("r2Key");
    expect(res.body).not.toContain("orgs/");
  });

  it("download disposition is validated before any URL is signed; valid values return only id/url/expiry", async () => {
    const { deps, presignedGets } = attachmentDeps();
    harness = await createHarness(deps);
    const auth = { authorization: `Bearer ${harness.tokenMember}` };
    for (const query of ["disposition=evil", "disposition=attachment&filename=x.exe", "foo=1"]) {
      const bad = await harness.app.inject({
        method: "GET",
        url: attachmentsUrl(ORG_A, PROJECT_A1, DISC_A, `/${ATT_A}/download?${query}`),
        headers: auth,
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error?.code).toBe(ErrorCode.VALIDATION_ERROR);
    }
    expect(presignedGets).toEqual([]);
    const good = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_A, PROJECT_A1, DISC_A, `/${ATT_A}/download?disposition=attachment`),
      headers: auth,
    });
    expect(good.statusCode).toBe(200);
    expect(Object.keys(good.json().data).sort()).toEqual(["downloadUrl", "expiresAt", "id"]);
    expect(presignedGets).toEqual([`orgs/${ORG_A}/projects/${PROJECT_A1}/discussions/${DISC_A}/attachments/${ATT_A}/secret.png`]);
  });
});
