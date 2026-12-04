import type { Clock } from "../../lib/crypto.js";
import { AppError, ErrorCode } from "../../errors.js";
import type { NotificationsRepository, NotificationRecord } from "./notifications.repository.js";

function toPublic(row: NotificationRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    type: row.type,
    payload: row.payload,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class NotificationsService {
  constructor(
    private readonly repo: NotificationsRepository,
    private readonly clock: Clock,
  ) {}

  async list(orgId: string, userId: string, limit: number) {
    const rows = await this.repo.listForUser(orgId, userId, limit);
    return { notifications: rows.map(toPublic) };
  }

  async unreadCount(orgId: string, userId: string) {
    const count = await this.repo.countUnread(orgId, userId);
    return { count };
  }

  async markRead(orgId: string, userId: string, id: string) {
    const row = await this.repo.markRead(orgId, userId, id, this.clock.now());
    if (!row) {
      throw new AppError(ErrorCode.NOTIFICATION_NOT_FOUND, "Notification not found", 404);
    }
    return toPublic(row);
  }

  async markAllRead(orgId: string, userId: string) {
    const updated = await this.repo.markAllRead(orgId, userId, this.clock.now());
    return { updated };
  }

  /** Used by task assign path and due_date_reminder consumer. */
  async createTaskAssigned(input: {
    orgId: string;
    userId: string;
    taskId: string;
    projectId: string;
    title: string;
    projectName: string;
  }) {
    return this.repo.create({
      orgId: input.orgId,
      userId: input.userId,
      type: "task_assigned",
      payload: {
        taskId: input.taskId,
        projectId: input.projectId,
        title: input.title,
        projectName: input.projectName,
      },
    });
  }

  async createDueDate(input: {
    orgId: string;
    userId: string;
    taskId: string;
    projectId: string;
    title: string;
    projectName: string;
    kind: "due_tomorrow" | "due_today" | "overdue";
    dueDate: string;
  }) {
    return this.repo.create({
      orgId: input.orgId,
      userId: input.userId,
      type: "due_date",
      payload: {
        taskId: input.taskId,
        projectId: input.projectId,
        title: input.title,
        projectName: input.projectName,
        kind: input.kind,
        dueDate: input.dueDate,
      },
    });
  }

  /** Discussion mention in-app row. */
  async createDiscussionMention(input: {
    orgId: string;
    userId: string;
    projectId: string;
    projectName: string;
    discussionId: string;
    discussionTitle: string;
    messageId: string;
    authorUserId: string;
    authorName: string;
  }) {
    return this.repo.create({
      orgId: input.orgId,
      userId: input.userId,
      type: "mention",
      payload: {
        projectId: input.projectId,
        projectName: input.projectName,
        discussionId: input.discussionId,
        discussionTitle: input.discussionTitle,
        messageId: input.messageId,
        authorUserId: input.authorUserId,
        authorName: input.authorName,
        reason: "mention",
      },
    });
  }

  /** Discussion subscription in-app row. */
  async createDiscussionSubscription(input: {
    orgId: string;
    userId: string;
    projectId: string;
    projectName: string;
    discussionId: string;
    discussionTitle: string;
    messageId: string;
    authorUserId: string;
    authorName: string;
  }) {
    return this.repo.create({
      orgId: input.orgId,
      userId: input.userId,
      type: "discussion_message",
      payload: {
        projectId: input.projectId,
        projectName: input.projectName,
        discussionId: input.discussionId,
        discussionTitle: input.discussionTitle,
        messageId: input.messageId,
        authorUserId: input.authorUserId,
        authorName: input.authorName,
        reason: "subscription",
      },
    });
  }
}
