import type { PrismaClient } from "@prisma/client";
import { parseCalendarDate } from "../tasks/tasks.dates.js";
import { jsonObject, type AuditLogRecord } from "../../lib/audit.js";

export type DueBuckets = {
  overdue: number;
  dueToday: number;
  upcoming: number;
  noDate: number;
};

export type TimeLoggedByAssigneeRow = {
  userId: string | null;
  name: string;
  durationSeconds: number;
};

export type TimesheetBuckets = {
  billableSeconds: number;
  nonBillableSeconds: number;
};

export type BurnupPoint = {
  date: string;
  totalTasks: number;
  completedTasks: number;
};

export type ProjectActivityRecord = AuditLogRecord & {
  actorName: string | null;
  actorEmail: string | null;
  taskTitle: string | null;
  taskNumber: number | null;
};

export type OverviewRepository = {
  countTaskTotals: (
    orgId: string,
    projectId: string,
  ) => Promise<{ totalTasks: number; completedTasks: number }>;
  upsertDailyStat: (input: {
    orgId: string;
    projectId: string;
    statDate: string;
    totalTasks: number;
    completedTasks: number;
  }) => Promise<void>;
  listBurnupPoints: (orgId: string, projectId: string) => Promise<BurnupPoint[]>;
  countDueBuckets: (orgId: string, projectId: string, today: string) => Promise<DueBuckets>;
  sumTimeLoggedByAssignee: (
    orgId: string,
    projectId: string,
  ) => Promise<TimeLoggedByAssigneeRow[]>;
  sumTimesheets: (input: {
    orgId: string;
    projectId: string;
    userId?: string;
    windowStart: Date;
  }) => Promise<TimesheetBuckets>;
  listProjectActivities: (input: {
    orgId: string;
    projectId: string;
    limit: number;
    cursorCreatedAt?: Date;
    cursorId?: string;
    q?: string;
    from?: string;
    to?: string;
  }) => Promise<ProjectActivityRecord[]>;
};

const openTaskWhere = {
  deletedAt: null,
  completedAt: null,
  stage: { isDoneColumn: false },
} as const;

export function createPrismaOverviewRepository(prisma: PrismaClient): OverviewRepository {
  return {
    async countTaskTotals(orgId, projectId) {
      const [totalTasks, completedTasks] = await Promise.all([
        prisma.task.count({
          where: { orgId, projectId, deletedAt: null },
        }),
        prisma.task.count({
          where: {
            orgId,
            projectId,
            deletedAt: null,
            OR: [{ completedAt: { not: null } }, { stage: { isDoneColumn: true } }],
          },
        }),
      ]);
      return { totalTasks, completedTasks };
    },

    async upsertDailyStat(input) {
      const statDate = parseCalendarDate(input.statDate);
      await prisma.projectDailyStat.upsert({
        where: {
          projectId_statDate: {
            projectId: input.projectId,
            statDate,
          },
        },
        create: {
          orgId: input.orgId,
          projectId: input.projectId,
          statDate,
          totalTasks: input.totalTasks,
          completedTasks: input.completedTasks,
        },
        update: {
          totalTasks: input.totalTasks,
          completedTasks: input.completedTasks,
        },
      });
    },

    async listBurnupPoints(orgId, projectId) {
      const rows = await prisma.projectDailyStat.findMany({
        where: { orgId, projectId },
        orderBy: { statDate: "asc" },
        select: {
          statDate: true,
          totalTasks: true,
          completedTasks: true,
        },
      });
      return rows.map((row) => ({
        date: row.statDate.toISOString().slice(0, 10),
        totalTasks: row.totalTasks,
        completedTasks: row.completedTasks,
      }));
    },

    async countDueBuckets(orgId, projectId, today) {
      const todayDate = parseCalendarDate(today);
      const base = { orgId, projectId, ...openTaskWhere };
      const [overdue, dueToday, upcoming, noDate] = await Promise.all([
        prisma.task.count({
          where: { ...base, dueDate: { lt: todayDate, not: null } },
        }),
        prisma.task.count({
          where: { ...base, dueDate: todayDate },
        }),
        prisma.task.count({
          where: { ...base, dueDate: { gt: todayDate } },
        }),
        prisma.task.count({
          where: { ...base, dueDate: null },
        }),
      ]);
      return { overdue, dueToday, upcoming, noDate };
    },

    async sumTimeLoggedByAssignee(orgId, projectId) {
      const groups = await prisma.timeEntry.groupBy({
        by: ["userId"],
        where: {
          orgId,
          projectId,
          endedAt: { not: null },
          durationSeconds: { not: null },
        },
        _sum: { durationSeconds: true },
      });
      if (groups.length === 0) {
        return [];
      }
      const userIds = groups.map((g) => g.userId);
      const users = await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true },
      });
      const nameById = new Map(users.map((u) => [u.id, u.name]));
      return groups
        .map((g) => ({
          userId: g.userId,
          name: nameById.get(g.userId) ?? "Unknown",
          durationSeconds: g._sum.durationSeconds ?? 0,
        }))
        .sort((a, b) => b.durationSeconds - a.durationSeconds);
    },

    async sumTimesheets(input) {
      const whereBase = {
        orgId: input.orgId,
        projectId: input.projectId,
        endedAt: { not: null, gte: input.windowStart },
        durationSeconds: { not: null },
        ...(input.userId ? { userId: input.userId } : {}),
      };
      const [billable, nonBillable] = await Promise.all([
        prisma.timeEntry.aggregate({
          where: { ...whereBase, billable: true },
          _sum: { durationSeconds: true },
        }),
        prisma.timeEntry.aggregate({
          where: { ...whereBase, billable: false },
          _sum: { durationSeconds: true },
        }),
      ]);
      return {
        billableSeconds: billable._sum.durationSeconds ?? 0,
        nonBillableSeconds: nonBillable._sum.durationSeconds ?? 0,
      };
    },

    async listProjectActivities(input) {
      const limit = input.limit;
      const q = input.q?.trim() ?? "";
      const createdAtFilter: { gte?: Date; lt?: Date } = {};
      if (input.from) {
        createdAtFilter.gte = parseCalendarDate(input.from);
      }
      if (input.to) {
        const exclusiveEnd = parseCalendarDate(input.to);
        exclusiveEnd.setUTCDate(exclusiveEnd.getUTCDate() + 1);
        createdAtFilter.lt = exclusiveEnd;
      }

      const searchOr: Record<string, unknown>[] = [];
      if (q) {
        searchOr.push(
          { task: { title: { contains: q, mode: "insensitive" } } },
          { actor: { name: { contains: q, mode: "insensitive" } } },
          { actor: { email: { contains: q, mode: "insensitive" } } },
        );
        const numberMatch = /^#?(\d+)$/.exec(q);
        if (numberMatch) {
          searchOr.push({ task: { number: Number(numberMatch[1]) } });
        }
      }

      const rows = await prisma.auditLog.findMany({
        where: {
          orgId: input.orgId,
          taskId: { not: null },
          task: {
            projectId: input.projectId,
            orgId: input.orgId,
          },
          ...(Object.keys(createdAtFilter).length > 0 ? { createdAt: createdAtFilter } : {}),
          ...(searchOr.length > 0 ? { OR: searchOr } : {}),
          ...(input.cursorCreatedAt && input.cursorId
            ? {
                AND: [
                  {
                    OR: [
                      { createdAt: { lt: input.cursorCreatedAt } },
                      {
                        createdAt: input.cursorCreatedAt,
                        id: { lt: input.cursorId },
                      },
                    ],
                  },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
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
          actor: { select: { name: true, email: true } },
          task: { select: { title: true, number: true } },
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
        actorName: row.actor?.name ?? null,
        actorEmail: row.actor?.email ?? null,
        taskTitle: row.task?.title ?? null,
        taskNumber: row.task?.number ?? null,
      }));
    },
  };
}
