import type { Prisma, PrismaClient } from "@prisma/client";

export const AuditAction = {
  TASK_CREATED: "task.created",
  TASK_UPDATED: "task.updated",
  TASK_MOVED: "task.moved",
  TASK_DELETED: "task.deleted",
  COMMENT_CREATED: "comment.created",
  COMMENT_UPDATED: "comment.updated",
  COMMENT_DELETED: "comment.deleted",
  DISCUSSION_CREATED: "discussion.created",
  DISCUSSION_UPDATED: "discussion.updated",
  DISCUSSION_ARCHIVED: "discussion.archived",
  DISCUSSION_UNARCHIVED: "discussion.unarchived",
  DISCUSSION_TRASHED: "discussion.trashed",
  DISCUSSION_RESTORED: "discussion.restored",
  DISCUSSION_MESSAGE_CREATED: "discussion_message.created",
  DISCUSSION_MESSAGE_UPDATED: "discussion_message.updated",
  DISCUSSION_MESSAGE_DELETED: "discussion_message.deleted",
  DISCUSSION_MESSAGE_REACTION_ADDED: "discussion_message.reaction_added",
  DISCUSSION_MESSAGE_REACTION_REMOVED: "discussion_message.reaction_removed",
  DISCUSSION_ATTACHMENT_CREATED: "discussion_attachment.created",
  DISCUSSION_ATTACHMENT_DELETED: "discussion_attachment.deleted",
  DISCUSSION_CATEGORY_CREATED: "discussion_category.created",
  DISCUSSION_CATEGORY_UPDATED: "discussion_category.updated",
  DISCUSSION_CATEGORY_DELETED: "discussion_category.deleted",
  ATTACHMENT_CREATED: "attachment.created",
  ATTACHMENT_DELETED: "attachment.deleted",
  PROOF_ANNOTATION_CREATED: "proof_annotation.created",
  PROOF_ANNOTATION_UPDATED: "proof_annotation.updated",
  PROOF_ANNOTATION_RESOLVED: "proof_annotation.resolved",
  PROOF_ANNOTATION_DELETED: "proof_annotation.deleted",
  PROOF_APPROVAL_CHANGED: "proof.approval_changed",
  ATTACHMENT_VERSION_CREATED: "attachment.version_created",
  DISCUSSION_PROOF_ANNOTATION_CREATED: "discussion_proof.annotation.created",
  DISCUSSION_PROOF_ANNOTATION_UPDATED: "discussion_proof.annotation.updated",
  DISCUSSION_PROOF_ANNOTATION_RESOLVED: "discussion_proof.annotation.resolved",
  DISCUSSION_PROOF_ANNOTATION_DELETED: "discussion_proof.annotation.deleted",
  DISCUSSION_PROOF_APPROVAL_CHANGED: "discussion_proof.approval_changed",
  DISCUSSION_PROOF_VERSION_CREATED: "discussion_proof.version_created",
  TIME_ENTRY_CREATED: "time_entry.created",
  TIME_ENTRY_DELETED: "time_entry.deleted",
  DEPENDENCY_CREATED: "dependency.created",
  DEPENDENCY_DELETED: "dependency.deleted",
} as const;

export type AuditWriteInput = {
  orgId: string | null;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  taskId?: string | null;
  metadata?: Record<string, unknown>;
};

export type AuditLogRecord = {
  id: string;
  orgId: string | null;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  taskId: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
};

export type AuditDb = {
  auditLog: {
    create: PrismaClient["auditLog"]["create"];
    findMany: PrismaClient["auditLog"]["findMany"];
  };
};

export function jsonObject(value: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export async function writeAuditLog(db: AuditDb, input: AuditWriteInput): Promise<void> {
  await db.auditLog.create({
    data: {
      orgId: input.orgId,
      actorUserId: input.actorUserId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      taskId: input.taskId ?? null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}

export async function listTaskHistory(
  db: AuditDb,
  orgId: string,
  taskId: string,
): Promise<AuditLogRecord[]> {
  const rows = await db.auditLog.findMany({
    where: { orgId, taskId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      orgId: true,
      actorUserId: true,
      action: true,
      resourceType: true,
      resourceId: true,
      taskId: true,
      metadata: true,
      createdAt: true,
    },
  });
  return rows.map((row) => ({
    id: row.id,
    orgId: row.orgId,
    actorUserId: row.actorUserId,
    action: row.action,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    taskId: row.taskId,
    metadata: jsonObject(row.metadata),
    createdAt: row.createdAt,
  }));
}

export function toPublicHistoryEntry(row: AuditLogRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    taskId: row.taskId,
    actorUserId: row.actorUserId,
    action: row.action,
    createdAt: row.createdAt.toISOString(),
    metadata: row.metadata,
  };
}

export function createMemoryAudits() {
  const rows: AuditLogRecord[] = [];
  return {
    rows,
    async write(input: AuditWriteInput): Promise<void> {
      rows.push({
        id: `audit-${String(rows.length + 1).padStart(4, "0")}`,
        orgId: input.orgId,
        actorUserId: input.actorUserId,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        taskId: input.taskId ?? null,
        metadata: input.metadata ?? {},
        createdAt: new Date(Date.now() + rows.length),
      });
    },
    listTask(orgId: string, taskId: string): AuditLogRecord[] {
      return rows
        .filter((row) => row.orgId === orgId && row.taskId === taskId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    },
  };
}
