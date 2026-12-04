import type { DependencyType, OrgRole, PrismaClient, TaskPriority } from "@prisma/client";
import { Prisma as PrismaNS } from "@prisma/client";
import { writeAuditLog, type AuditWriteInput } from "../../lib/audit.js";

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
  deletedAt: Date | null;
};

export type GanttTaskRecord = {
  id: string;
  orgId: string;
  projectId: string;
  stageId: string;
  parentTaskId: string | null;
  number: number;
  title: string;
  priority: TaskPriority;
  position: number;
  assigneeUserIds: string[];
  createdByUserId: string | null;
  dueDate: Date | null;
  startDate: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type DependencyRecord = {
  id: string;
  orgId: string;
  predecessorId: string;
  successorId: string;
  type: DependencyType;
  createdAt: Date;
  updatedAt: Date;
};

export type DependenciesRepository = {
  findProject(orgId: string, projectId: string): Promise<ProjectRef | null>;
  findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null>;
  findTask(orgId: string, projectId: string, taskId: string): Promise<TaskRef | null>;
  findTaskInOrg(orgId: string, taskId: string): Promise<TaskRef | null>;
  listGanttTasks(orgId: string, projectId: string): Promise<GanttTaskRecord[]>;
  listProjectDependencies(orgId: string, projectId: string): Promise<DependencyRecord[]>;
  findDependency(orgId: string, projectId: string, dependencyId: string): Promise<DependencyRecord | null>;
  createDependency(input: {
    orgId: string;
    predecessorId: string;
    successorId: string;
    audit?: AuditWriteInput;
  }): Promise<DependencyRecord>;
  deleteDependency(
    orgId: string,
    dependencyId: string,
    audit?: AuditWriteInput,
  ): Promise<boolean>;
};

const dependencySelect = {
  id: true,
  orgId: true,
  predecessorId: true,
  successorId: true,
  type: true,
  createdAt: true,
  updatedAt: true,
} as const;

export function isDependencyDuplicate(error: unknown): boolean {
  if (!(error instanceof PrismaNS.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const blob = `${error.message} ${JSON.stringify(error.meta ?? {})}`;
  if (blob.includes("predecessor_id") || blob.includes("predecessorId")) {
    return true;
  }
  const target = error.meta?.target;
  if (Array.isArray(target)) {
    return target.some((part) => String(part).includes("predecessor"));
  }
  return false;
}

export function createPrismaDependenciesRepository(prisma: PrismaClient): DependenciesRepository {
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
        select: { id: true, orgId: true, projectId: true, deletedAt: true },
      });
    },

    async findTaskInOrg(orgId, taskId) {
      return prisma.task.findFirst({
        where: { id: taskId, orgId, deletedAt: null },
        select: { id: true, orgId: true, projectId: true, deletedAt: true },
      });
    },

    async listGanttTasks(orgId, projectId) {
      const rows = await prisma.task.findMany({
        where: { orgId, projectId, deletedAt: null },
        orderBy: [{ position: "asc" }, { number: "asc" }],
        select: {
          id: true,
          orgId: true,
          projectId: true,
          stageId: true,
          parentTaskId: true,
          number: true,
          title: true,
          priority: true,
          position: true,
          createdByUserId: true,
          dueDate: true,
          startDate: true,
          completedAt: true,
          createdAt: true,
          updatedAt: true,
          assignees: { select: { userId: true }, orderBy: { assignedAt: "asc" } },
        },
      });
      return rows.map((row) => ({
        id: row.id,
        orgId: row.orgId,
        projectId: row.projectId,
        stageId: row.stageId,
        parentTaskId: row.parentTaskId,
        number: row.number,
        title: row.title,
        priority: row.priority,
        position: row.position,
        assigneeUserIds: row.assignees.map((a) => a.userId),
        createdByUserId: row.createdByUserId,
        dueDate: row.dueDate,
        startDate: row.startDate,
        completedAt: row.completedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
    },

    async listProjectDependencies(orgId, projectId) {
      const taskIds = await prisma.task.findMany({
        where: { orgId, projectId, deletedAt: null },
        select: { id: true },
      });
      const ids = taskIds.map((row) => row.id);
      if (ids.length === 0) {
        return [];
      }
      return prisma.taskDependency.findMany({
        where: {
          orgId,
          predecessorId: { in: ids },
          successorId: { in: ids },
        },
        select: dependencySelect,
        orderBy: { createdAt: "asc" },
      });
    },

    async findDependency(orgId, projectId, dependencyId) {
      const row = await prisma.taskDependency.findFirst({
        where: { id: dependencyId, orgId },
        select: {
          ...dependencySelect,
          predecessor: { select: { projectId: true, deletedAt: true } },
          successor: { select: { projectId: true, deletedAt: true } },
        },
      });
      if (!row) {
        return null;
      }
      if (
        row.predecessor.projectId !== projectId ||
        row.successor.projectId !== projectId ||
        row.predecessor.deletedAt ||
        row.successor.deletedAt
      ) {
        return null;
      }
      return {
        id: row.id,
        orgId: row.orgId,
        predecessorId: row.predecessorId,
        successorId: row.successorId,
        type: row.type,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    },

    async createDependency(input) {
      return prisma.$transaction(async (tx) => {
        const row = await tx.taskDependency.create({
          data: {
            orgId: input.orgId,
            predecessorId: input.predecessorId,
            successorId: input.successorId,
            type: "finish_to_start",
          },
          select: dependencySelect,
        });
        if (input.audit) {
          await writeAuditLog(tx, {
            ...input.audit,
            resourceId: row.id,
          });
        }
        return row;
      });
    },

    async deleteDependency(orgId, dependencyId, audit) {
      return prisma.$transaction(async (tx) => {
        const existing = await tx.taskDependency.findFirst({
          where: { id: dependencyId, orgId },
          select: { id: true },
        });
        if (!existing) {
          return false;
        }
        await tx.taskDependency.delete({ where: { id: dependencyId } });
        if (audit) {
          await writeAuditLog(tx, audit);
        }
        return true;
      });
    },
  };
}
