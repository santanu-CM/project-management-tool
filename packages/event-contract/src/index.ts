/**
 * Shared Node <-> Go event names and payload shapes.
 *
 * notification-service, job-service, and realtime-service all subscribe to
 * EVENT_STREAM. They must NOT treat every entry as safe to fan out or log.
 *
 * realtime-service MUST use an explicit ALLOW-LIST of event types it may
 * broadcast to SSE clients (e.g. task_assigned, comment_added, task_updated).
 * Never default-forward the whole stream. Events in
 * NEVER_BROADCAST_TO_REALTIME contain tokens/credentials and must never appear
 * on that allow-list.
 *
 * notification-service and job-service must redact token/credential fields
 * (e.g. payload.resetToken, payload.inviteToken) before any log line, including
 * Loki - never log the full event JSON for those types.
 */

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const neverBroadcastJson = require("../never-broadcast.json") as string[];

export const EVENT_STREAM = "pm.events";

export const EventName = {
  /**
   * NEVER broadcast via realtime-service.
   * Payload includes the raw password-reset token for the email link.
   * Redact payload.resetToken before logging.
   */
  passwordResetRequested: "password_reset_requested",
  /**
   * NEVER broadcast via realtime-service.
   * Payload includes the raw invite token for the setup/join email.
   * Redact payload.inviteToken before logging.
   */
  inviteCreated: "invite_created",
  /**
   * Published by job-service after a due-date reminder scan.
   * Payload has no tokens - safe to allow-list for SSE later.
   */
  dueDateReminder: "due_date_reminder",
  taskAssigned: "task_assigned",
  taskUpdated: "task_updated",
  commentAdded: "comment_added",
  /**
   * Published after a discussion message is created.
   * Safe for realtime-service allow-list. Edit/delete SSE deferred
   * ("Discussion live sync - message edit/delete SSE").
   * Org-wide page sync only - do not use for notification bell.
   */
  discussionMessageAdded: "discussion_message_added",
  /**
   * Personal Discussion notification. One event per recipient.
   * Node writes in-app Notification rows first; Go emails; realtime
   * delivers only to payload.recipientUserId.
   */
  discussionNotify: "discussion_notify",
  /**
   * Published after a proof annotation is created, edited, resolved, reopened,
   * or deleted. Org-wide, IDs only - no body text. Clients
   * refetch through the API, which enforces project/task visibility.
   */
  proofAnnotationChanged: "proof_annotation_changed",
  /**
   * Published when a proofable Files-section file (or a later proof version)
   * is uploaded. Org-wide, IDs only - no filename, no storage key.
   */
  proofFileUploaded: "proof_file_uploaded",
  /**
   * Discussion attachment proof annotation changes. ID-only payload.
   * Private topics: one event per reader with recipientUserId (page-sync pattern).
   */
  discussionProofAnnotationChanged: "discussion_proof_annotation_changed",
  /**
   * New proof version on a discussion attachment. ID-only payload.
   */
  discussionProofFileUploaded: "discussion_proof_file_uploaded",
} as const;

export type EventNameValue = (typeof EventName)[keyof typeof EventName];

/** Sensitive events: never SSE-broadcast; redact tokens before logging. Source: never-broadcast.json */
export const NEVER_BROADCAST_TO_REALTIME: readonly string[] = neverBroadcastJson;

export function isRealtimeBroadcastForbidden(name: string): boolean {
  return (NEVER_BROADCAST_TO_REALTIME as readonly string[]).includes(name);
}

export type PasswordResetRequestedV1 = {
  name: typeof EventName.passwordResetRequested;
  version: 1;
  occurredAt: string;
  payload: {
    userId: string;
    email: string;
    /** Raw single-use token. NEVER send to SSE. NEVER log. */
    resetToken: string;
    expiresAt: string;
  };
};

export type InviteCreatedV1 = {
  name: typeof EventName.inviteCreated;
  version: 1;
  occurredAt: string;
  payload: {
    inviteId: string;
    orgId: string;
    orgName: string;
    email: string;
    inviteeName?: string;
    role: string;
    /** Raw single-use token. NEVER send to SSE. NEVER log. */
    inviteToken: string;
    expiresAt: string;
    invitedByUserId: string;
  };
};

export type DueDateReminderKind = "due_tomorrow" | "due_today" | "overdue";

export type DueDateReminderV1 = {
  name: typeof EventName.dueDateReminder;
  version: 1;
  occurredAt: string;
  payload: {
    taskId: string;
    orgId: string;
    projectId: string;
    title: string;
    projectName: string;
    assigneeUserId: string;
    email: string;
    /** Calendar DATE as YYYY-MM-DD, not an instant. */
    dueDate: string;
    kind: DueDateReminderKind;
    timezone: string;
  };
};

export type TaskAssignedV1 = {
  name: typeof EventName.taskAssigned;
  version: 1;
  occurredAt: string;
  payload: {
    orgId: string;
    projectId: string;
    projectName: string;
    taskId: string;
    title: string;
    assigneeUserId: string;
    email: string;
    assignedByUserId: string;
    /** Calendar DATE as YYYY-MM-DD, or null. */
    dueDate: string | null;
  };
};

export type TaskUpdatedV1 = {
  name: typeof EventName.taskUpdated;
  version: 1;
  occurredAt: string;
  payload: {
    orgId: string;
    projectId: string;
    taskId: string;
    stageId: string;
    /**
     * Ids only - no title or other task content. task_updated is broadcast
     * org-wide by realtime-service, so it must not carry anything a user who
     * cannot see the project should not read.
     */
    actorUserId: string;
    change: "created" | "updated" | "moved" | "deleted";
  };
};

export type CommentAddedV1 = {
  name: typeof EventName.commentAdded;
  version: 1;
  occurredAt: string;
  payload: {
    orgId: string;
    projectId: string;
    taskId: string;
    commentId: string;
    authorUserId: string;
  };
};

export type DiscussionMessageAddedV1 = {
  name: typeof EventName.discussionMessageAdded;
  version: 1;
  occurredAt: string;
  payload: {
    orgId: string;
    projectId: string;
    discussionId: string;
    messageId: string;
    authorUserId: string;
    /** Set only when the new message is a reply; omitted for top-level. */
    parentMessageId?: string;
    /**
     * Set only for private-topic page sync. When present, realtime delivers
     * to this user. Public topics omit it and stay org-wide.
     */
    recipientUserId?: string;
  };
};

export type DiscussionNotifyReason = "mention" | "subscription";

export type DiscussionNotifyV1 = {
  name: typeof EventName.discussionNotify;
  version: 1;
  occurredAt: string;
  payload: {
    orgId: string;
    projectId: string;
    projectName: string;
    discussionId: string;
    discussionTitle: string;
    messageId: string;
    authorUserId: string;
    authorName: string;
    recipientUserId: string;
    email: string;
    reason: DiscussionNotifyReason;
  };
};

export type ProofAnnotationChange = "created" | "updated" | "resolved" | "reopened" | "deleted";

export type ProofAnnotationChangedV1 = {
  name: typeof EventName.proofAnnotationChanged;
  version: 1;
  occurredAt: string;
  payload: {
    orgId: string;
    projectId: string;
    taskId: string;
    attachmentId: string;
    annotationId: string;
    change: ProofAnnotationChange;
    actorUserId: string;
  };
};

export type ProofFileUploadedV1 = {
  name: typeof EventName.proofFileUploaded;
  version: 1;
  occurredAt: string;
  payload: {
    orgId: string;
    projectId: string;
    taskId: string;
    attachmentId: string;
    /** First version's id; equals attachmentId until versions exist. */
    proofRootId: string;
    version: number;
    contentType: string;
    uploadedByUserId: string;
  };
};

export type DiscussionProofAnnotationChangedV1 = {
  name: typeof EventName.discussionProofAnnotationChanged;
  version: 1;
  occurredAt: string;
  payload: {
    orgId: string;
    projectId: string;
    discussionId: string;
    attachmentId: string;
    annotationId: string;
    change: ProofAnnotationChange;
    actorUserId: string;
    recipientUserId?: string;
  };
};

export type DiscussionProofFileUploadedV1 = {
  name: typeof EventName.discussionProofFileUploaded;
  version: 1;
  occurredAt: string;
  payload: {
    orgId: string;
    projectId: string;
    discussionId: string;
    attachmentId: string;
    proofRootId: string;
    version: number;
    contentType: string;
    uploadedByUserId: string;
    recipientUserId?: string;
  };
};
