import type { OrgRole, PrismaClient, TimeEntrySource } from "@prisma/client";
import { Prisma as PrismaNS } from "@prisma/client";
import { writeAuditLog, type AuditWriteInput } from "../../lib/audit.js";

export const RUNNING_TIMER_INDEX = "time_entries_one_running_timer";

export type ProjectRef = {
  id: string;
  orgId: string;
};

export type MemberRef = {
  userId: string;
  role: OrgRole;
};

export type TaskRef = {
  id: string;
  orgId: string;
  projectId: string;
};

export type TimeEntryRecord = {
  id: string;
  orgId: string;
  projectId: string;
  taskId: string;
  userId: string;
  startedAt: Date;
  endedAt: Date | null;
  durationSeconds: number | null;
  billable: boolean;
  source: TimeEntrySource;
  createdAt: Date;
  updatedAt: Date;
};

export type TimeRepository = {
  findProject(orgId: string, projectId: string): Promise<ProjectRef | null>;
  findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null>;
  findTask(orgId: string, projectId: string, taskId: string): Promise<TaskRef | null>;
  findRunningTimer(orgId: string, userId: string): Promise<TimeEntryRecord | null>;
  findTimeEntry(orgId: string, taskId: string, entryId: string): Promise<TimeEntryRecord | null>;
  listTaskEntries(orgId: string, taskId: string): Promise<TimeEntryRecord[]>;
  listProjectEntries(orgId: string, projectId: string, userId?: string): Promise<TimeEntryRecord[]>;
  createRunningTimer(input: {
    orgId: string;
    projectId: string;
    taskId: string;
    userId: string;
    startedAt: Date;
    billable: boolean;
  }): Promise<TimeEntryRecord>;
  stopRunningTimer(input: {
    orgId: string;
    userId: string;
    endedAt: Date;
    durationSeconds: number;
    audit?: AuditWriteInput;
  }): Promise<TimeEntryRecord | null>;
  createManualEntry(input: {
    orgId: string;
    projectId: string;
    taskId: string;
    userId: string;
    startedAt: Date;
    endedAt: Date;
    durationSeconds: number;
    billable: boolean;
    audit?: AuditWriteInput;
  }): Promise<TimeEntryRecord>;
  deleteTimeEntry(orgId: string, taskId: string, entryId: string, audit?: AuditWriteInput): Promise<boolean>;
  writeAuditLog(input: AuditWriteInput): Promise<void>;
};

const timeSelect = {
  id: true,
  orgId: true,
  projectId: true,
  taskId: true,
  userId: true,
  startedAt: true,
  endedAt: true,
  durationSeconds: true,
  billable: true,
  source: true,
  createdAt: true,
  updatedAt: true,
} as const;

export function isRunningTimerConflict(error: unknown): boolean {
  if (!(error instanceof PrismaNS.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const blob = `${error.message} ${JSON.stringify(error.meta ?? {})}`;
  if (blob.includes(RUNNING_TIMER_INDEX)) {
    return true;
  }
  const target = error.meta?.target;
  if (Array.isArray(target)) {
    const fields = target.map(String);
    return fields.includes("user_id") && fields.includes("org_id");
  }
  return false;
}

export function createPrismaTimeRepository(prisma: PrismaClient): TimeRepository {
  return {
    async findProject(orgId, projectId) {
      return prisma.project.findFirst({
        where: { id: projectId, orgId, deletedAt: null },
        select: { id: true, orgId: true },
      });
    },

    async findProjectMember(orgId, projectId, userId) {
      return prisma.projectMember.findFirst({
        where: { orgId, projectId, userId },
        select: { userId: true, role: true },
      });
    },

    async findTask(orgId, projectId, taskId) {
      return prisma.task.findFirst({
        where: { id: taskId, orgId, projectId, deletedAt: null },
        select: { id: true, orgId: true, projectId: true },
      });
    },

    async findRunningTimer(orgId, userId) {
      return prisma.timeEntry.findFirst({
        where: { orgId, userId, endedAt: null },
        select: timeSelect,
      });
    },

    async findTimeEntry(orgId, taskId, entryId) {
      return prisma.timeEntry.findFirst({
        where: { id: entryId, orgId, taskId },
        select: timeSelect,
      });
    },

    async listTaskEntries(orgId, taskId) {
      return prisma.timeEntry.findMany({
        where: { orgId, taskId },
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        select: timeSelect,
      });
    },

    async listProjectEntries(orgId, projectId, userId) {
      return prisma.timeEntry.findMany({
        where: { orgId, projectId, ...(userId ? { userId } : {}) },
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        select: timeSelect,
      });
    },

    async createRunningTimer(input) {
      return prisma.timeEntry.create({
        data: {
          orgId: input.orgId,
          projectId: input.projectId,
          taskId: input.taskId,
          userId: input.userId,
          startedAt: input.startedAt,
          endedAt: null,
          durationSeconds: null,
          billable: input.billable,
          source: "timer",
        },
        select: timeSelect,
      });
    },

    async stopRunningTimer(input) {
      return prisma.$transaction(async (tx) => {
        const running = await tx.timeEntry.findFirst({
          where: { orgId: input.orgId, userId: input.userId, endedAt: null },
          select: { id: true },
        });
        if (!running) {
          return null;
        }
        const row = await tx.timeEntry.update({
          where: { id: running.id },
          data: { endedAt: input.endedAt, durationSeconds: input.durationSeconds },
          select: timeSelect,
        });
        if (input.audit) {
          await writeAuditLog(tx, {
            ...input.audit,
            resourceId: row.id,
            taskId: row.taskId,
            metadata: {
              ...(input.audit.metadata ?? {}),
              timeEntryId: row.id,
              durationSeconds: row.durationSeconds,
            },
          });
        }
        return row;
      });
    },

    async createManualEntry(input) {
      return prisma.$transaction(async (tx) => {
        const row = await tx.timeEntry.create({
          data: {
            orgId: input.orgId,
            projectId: input.projectId,
            taskId: input.taskId,
            userId: input.userId,
            startedAt: input.startedAt,
            endedAt: input.endedAt,
            durationSeconds: input.durationSeconds,
            billable: input.billable,
            source: "manual",
          },
          select: timeSelect,
        });
        if (input.audit) {
          await writeAuditLog(tx, {
            ...input.audit,
            resourceId: row.id,
            taskId: row.taskId,
            metadata: {
              ...(input.audit.metadata ?? {}),
              timeEntryId: row.id,
              durationSeconds: row.durationSeconds,
            },
          });
        }
        return row;
      });
    },

    async deleteTimeEntry(orgId, taskId, entryId, audit) {
      const existing = await prisma.timeEntry.findFirst({
        where: { id: entryId, orgId, taskId },
        select: { id: true },
      });
      if (!existing) {
        return false;
      }
      await prisma.$transaction(async (tx) => {
        await tx.timeEntry.delete({ where: { id: entryId } });
        if (audit) {
          await writeAuditLog(tx, audit);
        }
      });
      return true;
    },

    async writeAuditLog(input) {
      await writeAuditLog(prisma, input);
    },
  };
}
