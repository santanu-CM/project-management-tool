import type { OrgRole, Prisma, PrismaClient, TaskPriority } from "@prisma/client";
import { Prisma as PrismaNS } from "@prisma/client";
import { listTaskHistory, writeAuditLog, type AuditLogRecord, type AuditWriteInput } from "../../lib/audit.js";
import { compactMove, resolveMoveIndex, MoveAnchorError } from "./tasks.order.js";
import { AppError, ErrorCode } from "../../errors.js";

export type ProjectRef = {
  id: string;
  orgId: string;
  name: string;
};

export type MemberRef = {
  userId: string;
  role: OrgRole;
};

export type StageRecord = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  position: number;
  isDoneColumn: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type TaskListRecord = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  position: number;
  createdAt: Date;
  updatedAt: Date;
};

export type LabelRecord = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  color: string;
};

export type TaskRecord = {
  id: string;
  orgId: string;
  projectId: string;
  stageId: string;
  taskListId: string;
  parentTaskId: string | null;
  number: number;
  title: string;
  description: string;
  priority: TaskPriority;
  position: number;
  assigneeUserIds: string[];
  createdByUserId: string | null;
  dueDate: Date | null;
  startDate: Date | null;
  endDate: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  labels: LabelRecord[];
};

export type CreateTaskInput = {
  orgId: string;
  projectId: string;
  stageId: string;
  taskListId: string;
  parentTaskId: string | null;
  title: string;
  description: string;
  priority: TaskPriority;
  assigneeUserIds: string[];
  assignedByUserId: string;
  createdByUserId: string;
  dueDate: Date | null;
  labelIds: string[];
  completedAt: Date | null;
  audit?: AuditWriteInput;
};

export type UpdateTaskInput = {
  orgId: string;
  projectId: string;
  taskId: string;
  title?: string;
  description?: string;
  taskListId?: string;
  assigneeUserIds?: string[];
  assignedByUserId?: string;
  dueDate?: Date | null;
  startDate?: Date | null;
  priority?: TaskPriority;
  labelIds?: string[];
  audit?: AuditWriteInput;
};

export type MoveTaskInput = {
  orgId: string;
  projectId: string;
  taskId: string;
  destStageId: string;
  placement: import("./tasks.order.js").MovePlacement;
  now: Date;
  audit?: AuditWriteInput;
};

export type BoardColumnPageQuery = {
  stageId: string;
  taskListId?: string | null;
  limit: number;
  offset: number;
};

export type ListTasksPageQuery = {
  limit: number;
  offset: number;
  taskListId?: string;
  stageId?: string;
  parentTaskId?: string;
  assignee?: "unassigned" | string;
  priority?: TaskPriority;
  due?: "overdue" | "hasDate" | "none";
  /** Parsed UTC midnight calendar date when due=overdue. */
  today?: Date;
  sort: "title" | "dueDate" | "priority" | "position";
  sortDir: "asc" | "desc";
};

export type TasksRepository = {
  findProject: (orgId: string, projectId: string) => Promise<ProjectRef | null>;
  findProjectMember: (orgId: string, projectId: string, userId: string) => Promise<MemberRef | null>;
  findOrgMember: (orgId: string, userId: string) => Promise<MemberRef | null>;
  findUserEmail: (userId: string) => Promise<string | null>;

  listStages: (orgId: string, projectId: string) => Promise<StageRecord[]>;
  findStage: (orgId: string, projectId: string, stageId: string) => Promise<StageRecord | null>;
  createStage: (input: {
    orgId: string;
    projectId: string;
    name: string;
    isDoneColumn: boolean;
  }) => Promise<StageRecord>;
  updateStage: (input: {
    orgId: string;
    projectId: string;
    stageId: string;
    name?: string;
    isDoneColumn?: boolean;
  }) => Promise<StageRecord | null>;
  countStages: (orgId: string, projectId: string) => Promise<number>;
  countLiveTasksInStage: (orgId: string, projectId: string, stageId: string) => Promise<number>;
  deleteStage: (orgId: string, projectId: string, stageId: string) => Promise<boolean>;
  reorderStages: (orgId: string, projectId: string, orderedIds: string[]) => Promise<StageRecord[]>;

  listTaskLists: (orgId: string, projectId: string) => Promise<TaskListRecord[]>;
  findTaskList: (orgId: string, projectId: string, taskListId: string) => Promise<TaskListRecord | null>;
  createTaskList: (input: {
    orgId: string;
    projectId: string;
    name: string;
  }) => Promise<TaskListRecord>;
  updateTaskList: (input: {
    orgId: string;
    projectId: string;
    taskListId: string;
    name?: string;
  }) => Promise<TaskListRecord | null>;
  countTaskLists: (orgId: string, projectId: string) => Promise<number>;
  countLiveTasksInTaskList: (orgId: string, projectId: string, taskListId: string) => Promise<number>;
  deleteTaskList: (orgId: string, projectId: string, taskListId: string) => Promise<boolean>;
  reorderTaskLists: (orgId: string, projectId: string, orderedIds: string[]) => Promise<TaskListRecord[]>;

  listTasks: (
    orgId: string,
    projectId: string,
    filterTaskListId?: string | null,
  ) => Promise<TaskRecord[]>;
  listTasksPage: (
    orgId: string,
    projectId: string,
    query: ListTasksPageQuery,
  ) => Promise<{ rows: TaskRecord[]; total: number }>;
  /** Prefix/page of live tasks in one stage (optional task-list filter). */
  listBoardColumnTasks: (
    orgId: string,
    projectId: string,
    query: BoardColumnPageQuery,
  ) => Promise<{ rows: TaskRecord[]; total: number }>;
  /** True live-task counts per stage (optional task-list filter). */
  countTasksByStage: (
    orgId: string,
    projectId: string,
    filterTaskListId?: string | null,
  ) => Promise<Map<string, number>>;
  findTask: (orgId: string, projectId: string, taskId: string) => Promise<TaskRecord | null>;
  createTask: (input: CreateTaskInput) => Promise<TaskRecord>;
  updateTask: (input: UpdateTaskInput) => Promise<TaskRecord | null>;
  softDeleteTask: (
    orgId: string,
    projectId: string,
    taskId: string,
    deletedAt: Date,
    audit?: AuditWriteInput,
  ) => Promise<TaskRecord | null>;
  moveTask: (input: MoveTaskInput) => Promise<TaskRecord | null>;
  listTaskHistory: (orgId: string, taskId: string) => Promise<AuditLogRecord[]>;
  writeAuditLog: (input: AuditWriteInput) => Promise<void>;

  /** Per-task comment counts for live tasks in the project (org+project scoped). */
  countCommentsByTask: (orgId: string, projectId: string) => Promise<Map<string, number>>;
  /** Sum of completed time_entries.durationSeconds per task (running timers excluded). */
  sumLoggedSecondsByTask: (orgId: string, projectId: string) => Promise<Map<string, number>>;
  /** Comment counts for the given live task IDs only (org+project scoped). */
  countCommentsForTaskIds: (
    orgId: string,
    projectId: string,
    taskIds: string[],
  ) => Promise<Map<string, number>>;
  /** Logged seconds for the given task IDs only (org+project scoped). */
  sumLoggedSecondsForTaskIds: (
    orgId: string,
    projectId: string,
    taskIds: string[],
  ) => Promise<Map<string, number>>;
  /** Assignee user IDs per live task in the project (org+project scoped), ordered by assignedAt. */
  listAssigneesByTask: (orgId: string, projectId: string) => Promise<Map<string, string[]>>;
  countCommentsForTask: (orgId: string, projectId: string, taskId: string) => Promise<number>;
  sumLoggedSecondsForTask: (orgId: string, projectId: string, taskId: string) => Promise<number>;

  listLabels: (orgId: string, projectId: string) => Promise<LabelRecord[]>;
  createLabel: (input: {
    orgId: string;
    projectId: string;
    name: string;
    color: string;
  }) => Promise<LabelRecord>;
  findLabel: (orgId: string, projectId: string, labelId: string) => Promise<LabelRecord | null>;
  countTasksUsingLabel: (orgId: string, projectId: string, labelId: string) => Promise<number>;
  deleteLabel: (orgId: string, projectId: string, labelId: string) => Promise<LabelRecord | null>;
  findLabelsByIds: (orgId: string, projectId: string, ids: string[]) => Promise<LabelRecord[]>;
};

const listSelect = {
  id: true,
  orgId: true,
  projectId: true,
  name: true,
  position: true,
  isDoneColumn: true,
  createdAt: true,
  updatedAt: true,
} as const;

const taskListSelect = {
  id: true,
  orgId: true,
  projectId: true,
  name: true,
  position: true,
  createdAt: true,
  updatedAt: true,
} as const;

const labelSelect = {
  id: true,
  orgId: true,
  projectId: true,
  name: true,
  color: true,
} as const;

const taskInclude = {
  labels: { include: { label: { select: labelSelect } } },
  assignees: {
    orderBy: [{ assignedAt: "asc" }, { userId: "asc" }],
    select: { userId: true },
  },
  // `satisfies` (not `as const`): a readonly orderBy tuple is not assignable to
  // Prisma's mutable array type, which broke type-checking of every query using it.
} satisfies Prisma.TaskInclude;

type TaskRow = Prisma.TaskGetPayload<{ include: typeof taskInclude }>;

function toTaskRecord(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    stageId: row.stageId,
    taskListId: row.taskListId,
    parentTaskId: row.parentTaskId,
    number: row.number,
    title: row.title,
    description: row.description,
    priority: row.priority,
    position: row.position,
    assigneeUserIds: row.assignees.map((a) => a.userId),
    createdByUserId: row.createdByUserId,
    dueDate: row.dueDate,
    startDate: row.startDate,
    endDate: row.endDate,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
    labels: row.labels.map((link) => link.label),
  };
}

export function isTaskNestingDbError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const blob = `${error.message} ${error instanceof PrismaNS.PrismaClientKnownRequestError ? JSON.stringify(error.meta) : ""}`;
  return blob.includes("TASK_NESTING_NOT_ALLOWED");
}

export function createPrismaTasksRepository(prisma: PrismaClient): TasksRepository {
  return {
    async findProject(orgId, projectId) {
      return prisma.project.findFirst({
        where: { id: projectId, orgId, deletedAt: null },
        select: { id: true, orgId: true, name: true },
      });
    },

    async findProjectMember(orgId, projectId, userId) {
      const row = await prisma.projectMember.findFirst({
        where: { orgId, projectId, userId },
        select: { userId: true, role: true },
      });
      return row;
    },

    async findOrgMember(orgId, userId) {
      const row = await prisma.orgMember.findFirst({
        where: { orgId, userId, disabledAt: null },
        select: { userId: true, role: true },
      });
      return row;
    },

    async findUserEmail(userId) {
      const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      return row?.email ?? null;
    },

    async listStages(orgId, projectId) {
      return prisma.stage.findMany({
        where: { orgId, projectId },
        select: listSelect,
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
    },

    async findStage(orgId, projectId, stageId) {
      return prisma.stage.findFirst({
        where: { id: stageId, orgId, projectId },
        select: listSelect,
      });
    },

    async createStage(input) {
      const max = await prisma.stage.aggregate({
        where: { orgId: input.orgId, projectId: input.projectId },
        _max: { position: true },
      });
      const position = (max._max.position ?? -1) + 1;
      // Singularity: marking this stage done clears any other done stage in the
      // same project inside one transaction (partial unique index backs this).
      return prisma.$transaction(async (tx) => {
        if (input.isDoneColumn) {
          await tx.stage.updateMany({
            where: {
              orgId: input.orgId,
              projectId: input.projectId,
              isDoneColumn: true,
            },
            data: { isDoneColumn: false },
          });
        }
        return tx.stage.create({
          data: {
            orgId: input.orgId,
            projectId: input.projectId,
            name: input.name,
            isDoneColumn: input.isDoneColumn,
            position,
          },
          select: listSelect,
        });
      });
    },

    async updateStage(input) {
      const existing = await prisma.stage.findFirst({
        where: { id: input.stageId, orgId: input.orgId, projectId: input.projectId },
        select: { id: true },
      });
      if (!existing) {
        return null;
      }
      return prisma.$transaction(async (tx) => {
        if (input.isDoneColumn === true) {
          await tx.stage.updateMany({
            where: {
              orgId: input.orgId,
              projectId: input.projectId,
              isDoneColumn: true,
              NOT: { id: existing.id },
            },
            data: { isDoneColumn: false },
          });
        }
        return tx.stage.update({
          where: { id: existing.id },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.isDoneColumn !== undefined ? { isDoneColumn: input.isDoneColumn } : {}),
          },
          select: listSelect,
        });
      });
    },

    async countStages(orgId, projectId) {
      return prisma.stage.count({ where: { orgId, projectId } });
    },

    async countLiveTasksInStage(orgId, projectId, stageId) {
      return prisma.task.count({
        where: { orgId, projectId, stageId, deletedAt: null },
      });
    },

    async deleteStage(orgId, projectId, stageId) {
      // Soft-deleted tasks still reference stage_id (FK). Live emptiness is
      // enforced in the service; reassign soft-deleted rows before delete so
      // a visibly empty column does not fail with INTERNAL_ERROR / FK violation.
      return prisma.$transaction(async (tx) => {
        const fallback = await tx.stage.findFirst({
          where: { orgId, projectId, id: { not: stageId } },
          orderBy: { position: "asc" },
          select: { id: true },
        });
        if (!fallback) {
          return false;
        }
        await tx.task.updateMany({
          where: { orgId, projectId, stageId, deletedAt: { not: null } },
          data: { stageId: fallback.id },
        });
        const result = await tx.stage.deleteMany({
          where: { id: stageId, orgId, projectId },
        });
        return result.count > 0;
      });
    },

    async reorderStages(orgId, projectId, orderedIds) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM stages
          WHERE org_id = ${orgId}::uuid AND project_id = ${projectId}::uuid
          FOR UPDATE
        `;
        await Promise.all(
          orderedIds.map((id, position) =>
            tx.stage.updateMany({
              where: { id, orgId, projectId },
              data: { position },
            }),
          ),
        );
        return tx.stage.findMany({
          where: { orgId, projectId },
          select: listSelect,
          orderBy: [{ position: "asc" }, { id: "asc" }],
        });
      });
    },

    async listTaskLists(orgId, projectId) {
      return prisma.taskList.findMany({
        where: { orgId, projectId },
        select: taskListSelect,
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
    },

    async findTaskList(orgId, projectId, taskListId) {
      return prisma.taskList.findFirst({
        where: { id: taskListId, orgId, projectId },
        select: taskListSelect,
      });
    },

    async createTaskList(input) {
      const max = await prisma.taskList.aggregate({
        where: { orgId: input.orgId, projectId: input.projectId },
        _max: { position: true },
      });
      return prisma.taskList.create({
        data: {
          orgId: input.orgId,
          projectId: input.projectId,
          name: input.name,
          position: (max._max.position ?? -1) + 1,
        },
        select: taskListSelect,
      });
    },

    async updateTaskList(input) {
      const existing = await prisma.taskList.findFirst({
        where: { id: input.taskListId, orgId: input.orgId, projectId: input.projectId },
        select: { id: true },
      });
      if (!existing) {
        return null;
      }
      return prisma.taskList.update({
        where: { id: existing.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
        },
        select: taskListSelect,
      });
    },

    async countTaskLists(orgId, projectId) {
      return prisma.taskList.count({ where: { orgId, projectId } });
    },

    async countLiveTasksInTaskList(orgId, projectId, taskListId) {
      return prisma.task.count({
        where: { orgId, projectId, taskListId, deletedAt: null },
      });
    },

    async deleteTaskList(orgId, projectId, taskListId) {
      // Soft-deleted tasks still reference task_list_id. Reassign them before delete.
      return prisma.$transaction(async (tx) => {
        const fallback = await tx.taskList.findFirst({
          where: { orgId, projectId, id: { not: taskListId } },
          orderBy: { position: "asc" },
          select: { id: true },
        });
        if (!fallback) {
          return false;
        }
        await tx.task.updateMany({
          where: { orgId, projectId, taskListId, deletedAt: { not: null } },
          data: { taskListId: fallback.id },
        });
        const result = await tx.taskList.deleteMany({
          where: { id: taskListId, orgId, projectId },
        });
        return result.count > 0;
      });
    },

    async reorderTaskLists(orgId, projectId, orderedIds) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM task_lists
          WHERE org_id = ${orgId}::uuid AND project_id = ${projectId}::uuid
          FOR UPDATE
        `;
        await Promise.all(
          orderedIds.map((id, position) =>
            tx.taskList.updateMany({
              where: { id, orgId, projectId },
              data: { position },
            }),
          ),
        );
        return tx.taskList.findMany({
          where: { orgId, projectId },
          select: taskListSelect,
          orderBy: [{ position: "asc" }, { id: "asc" }],
        });
      });
    },

    async listTasks(orgId, projectId, filterTaskListId) {
      const rows = await prisma.task.findMany({
        where: {
          orgId,
          projectId,
          deletedAt: null,
          ...(filterTaskListId ? { taskListId: filterTaskListId } : {}),
        },
        include: taskInclude,
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
      return rows.map(toTaskRecord);
    },

    async listTasksPage(orgId, projectId, query) {
      const where: Prisma.TaskWhereInput = {
        orgId,
        projectId,
        deletedAt: null,
        ...(query.taskListId ? { taskListId: query.taskListId } : {}),
        ...(query.stageId ? { stageId: query.stageId } : {}),
        ...(query.parentTaskId ? { parentTaskId: query.parentTaskId } : {}),
        ...(query.priority ? { priority: query.priority } : {}),
      };

      if (query.assignee === "unassigned") {
        where.assignees = { none: {} };
      } else if (query.assignee) {
        where.assignees = { some: { userId: query.assignee } };
      }

      if (query.due === "none") {
        where.dueDate = null;
      } else if (query.due === "hasDate") {
        where.dueDate = { not: null };
      } else if (query.due === "overdue" && query.today) {
        where.dueDate = { lt: query.today, not: null };
        where.completedAt = null;
        where.stage = { isDoneColumn: false };
      }

      const dir = query.sortDir;
      let orderBy: Prisma.TaskOrderByWithRelationInput[];
      if (query.sort === "title") {
        orderBy = [{ title: dir }, { id: "asc" }];
      } else if (query.sort === "dueDate") {
        // Nulls last for asc (Prisma default for nullable varies - use explicit nulls)
        orderBy = [{ dueDate: { sort: dir, nulls: "last" } }, { id: "asc" }];
      } else if (query.sort === "priority") {
        orderBy = [{ priority: dir }, { id: "asc" }];
      } else {
        orderBy = [
          { stage: { position: "asc" } },
          { position: dir },
          { number: "asc" },
          { id: "asc" },
        ];
      }

      const [total, rows] = await Promise.all([
        prisma.task.count({ where }),
        prisma.task.findMany({
          where,
          include: taskInclude,
          orderBy,
          skip: query.offset,
          take: query.limit,
        }),
      ]);
      return { rows: rows.map(toTaskRecord), total };
    },

    async listBoardColumnTasks(orgId, projectId, query) {
      const where: Prisma.TaskWhereInput = {
        orgId,
        projectId,
        stageId: query.stageId,
        deletedAt: null,
        ...(query.taskListId ? { taskListId: query.taskListId } : {}),
      };
      const orderBy: Prisma.TaskOrderByWithRelationInput[] = query.taskListId
        ? [{ position: "asc" }, { id: "asc" }]
        : [{ taskList: { position: "asc" } }, { position: "asc" }, { id: "asc" }];
      const [total, rows] = await Promise.all([
        prisma.task.count({ where }),
        prisma.task.findMany({
          where,
          include: taskInclude,
          orderBy,
          skip: query.offset,
          take: query.limit,
        }),
      ]);
      return { rows: rows.map(toTaskRecord), total };
    },

    async countTasksByStage(orgId, projectId, filterTaskListId) {
      const rows = await prisma.task.groupBy({
        by: ["stageId"],
        where: {
          orgId,
          projectId,
          deletedAt: null,
          ...(filterTaskListId ? { taskListId: filterTaskListId } : {}),
        },
        _count: { _all: true },
      });
      return new Map(rows.map((row) => [row.stageId, row._count._all]));
    },

    async findTask(orgId, projectId, taskId) {
      const row = await prisma.task.findFirst({
        where: { id: taskId, orgId, projectId, deletedAt: null },
        include: taskInclude,
      });
      return row ? toTaskRecord(row) : null;
    },

    async createTask(input) {
      return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.orgId}))`;
        const maxNumber = await tx.task.aggregate({
          where: { orgId: input.orgId },
          _max: { number: true },
        });
        const maxPosition = await tx.task.aggregate({
          where: {
            orgId: input.orgId,
            projectId: input.projectId,
            taskListId: input.taskListId,
            stageId: input.stageId,
            deletedAt: null,
          },
          _max: { position: true },
        });
        const row = await tx.task.create({
          data: {
            orgId: input.orgId,
            projectId: input.projectId,
            stageId: input.stageId,
            taskListId: input.taskListId,
            parentTaskId: input.parentTaskId,
            number: (maxNumber._max.number ?? 0) + 1,
            title: input.title,
            description: input.description,
            priority: input.priority,
            position: (maxPosition._max.position ?? -1) + 1,
            createdByUserId: input.createdByUserId,
            dueDate: input.dueDate,
            completedAt: input.completedAt,
            labels: {
              create: input.labelIds.map((labelId) => ({
                orgId: input.orgId,
                labelId,
              })),
            },
            assignees: {
              create: input.assigneeUserIds.map((userId) => ({
                userId,
                assignedByUserId: input.assignedByUserId,
              })),
            },
          },
          include: taskInclude,
        });
        if (input.audit) {
          await writeAuditLog(tx, {
            ...input.audit,
            orgId: input.orgId,
            resourceId: row.id,
            taskId: row.id,
          });
        }
        return toTaskRecord(row);
      });
    },

    async updateTask(input) {
      const existing = await prisma.task.findFirst({
        where: { id: input.taskId, orgId: input.orgId, projectId: input.projectId, deletedAt: null },
        select: { id: true, taskListId: true, stageId: true },
      });
      if (!existing) {
        return null;
      }
      return prisma.$transaction(async (tx) => {
        if (input.labelIds) {
          await tx.taskLabel.deleteMany({ where: { orgId: input.orgId, taskId: existing.id } });
          if (input.labelIds.length > 0) {
            await tx.taskLabel.createMany({
              data: input.labelIds.map((labelId) => ({
                orgId: input.orgId,
                taskId: existing.id,
                labelId,
              })),
            });
          }
        }
        if (input.assigneeUserIds) {
          await tx.taskAssignee.deleteMany({ where: { orgId: input.orgId, taskId: existing.id } });
          if (input.assigneeUserIds.length > 0) {
            await tx.taskAssignee.createMany({
              data: input.assigneeUserIds.map((userId) => ({
                orgId: input.orgId,
                taskId: existing.id,
                userId,
                assignedByUserId: input.assignedByUserId ?? null,
              })),
            });
          }
        }

        let nextPosition: number | undefined;
        const movingList =
          input.taskListId !== undefined && input.taskListId !== existing.taskListId;
        if (movingList) {
          const destList = await tx.taskList.findFirst({
            where: {
              id: input.taskListId,
              orgId: input.orgId,
              projectId: input.projectId,
            },
            select: { id: true },
          });
          if (!destList) {
            return null;
          }
          await tx.$queryRaw`
            SELECT id FROM tasks
            WHERE org_id = ${input.orgId}::uuid
              AND task_list_id = ${existing.taskListId}::uuid
              AND stage_id = ${existing.stageId}::uuid
              AND deleted_at IS NULL
            ORDER BY position ASC, id ASC
            FOR UPDATE
          `;
          await tx.$queryRaw`
            SELECT id FROM tasks
            WHERE org_id = ${input.orgId}::uuid
              AND task_list_id = ${input.taskListId}::uuid
              AND stage_id = ${existing.stageId}::uuid
              AND deleted_at IS NULL
            ORDER BY position ASC, id ASC
            FOR UPDATE
          `;
          const maxPosition = await tx.task.aggregate({
            where: {
              orgId: input.orgId,
              projectId: input.projectId,
              taskListId: input.taskListId,
              stageId: existing.stageId,
              deletedAt: null,
              id: { not: existing.id },
            },
            _max: { position: true },
          });
          nextPosition = (maxPosition._max.position ?? -1) + 1;

          const sourceRows = await tx.task.findMany({
            where: {
              orgId: input.orgId,
              projectId: input.projectId,
              taskListId: existing.taskListId,
              stageId: existing.stageId,
              deletedAt: null,
              id: { not: existing.id },
            },
            select: { id: true },
            orderBy: [{ position: "asc" }, { id: "asc" }],
          });
          await Promise.all(
            sourceRows.map((row, position) =>
              tx.task.update({ where: { id: row.id }, data: { position } }),
            ),
          );
        }

        const row = await tx.task.update({
          where: { id: existing.id },
          data: {
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
            ...(input.startDate !== undefined ? { startDate: input.startDate } : {}),
            ...(input.priority !== undefined ? { priority: input.priority } : {}),
            ...(movingList
              ? { taskListId: input.taskListId, position: nextPosition }
              : {}),
          },
          include: taskInclude,
        });
        if (input.audit) {
          await writeAuditLog(tx, input.audit);
        }
        return toTaskRecord(row);
      });
    },

    async softDeleteTask(orgId, projectId, taskId, deletedAt, audit) {
      const existing = await prisma.task.findFirst({
        where: { id: taskId, orgId, projectId, deletedAt: null },
        select: { id: true },
      });
      if (!existing) {
        return null;
      }
      return prisma.$transaction(async (tx) => {
        const row = await tx.task.update({
          where: { id: existing.id },
          data: { deletedAt },
          include: taskInclude,
        });
        // Subtasks go with their parent; otherwise they stay live on the
        // board/table/Gantt pointing at a deleted task. Nesting is one level.
        await tx.task.updateMany({
          where: { parentTaskId: existing.id, orgId, projectId, deletedAt: null },
          data: { deletedAt },
        });
        if (audit) {
          await writeAuditLog(tx, audit);
        }
        return toTaskRecord(row);
      });
    },

    async moveTask(input) {
      return prisma.$transaction(async (tx) => {
        const task = await tx.task.findFirst({
          where: {
            id: input.taskId,
            orgId: input.orgId,
            projectId: input.projectId,
            deletedAt: null,
          },
        });
        if (!task) {
          return null;
        }
        const dest = await tx.stage.findFirst({
          where: { id: input.destStageId, orgId: input.orgId, projectId: input.projectId },
        });
        if (!dest) {
          return null;
        }

        const stageIds = task.stageId === dest.id ? [dest.id] : [task.stageId, dest.id];
        for (const stageId of stageIds) {
          await tx.$queryRaw`
            SELECT id FROM tasks
            WHERE org_id = ${input.orgId}::uuid
              AND task_list_id = ${task.taskListId}::uuid
              AND stage_id = ${stageId}::uuid
              AND deleted_at IS NULL
            ORDER BY position ASC, id ASC
            FOR UPDATE
          `;
        }

        const destRows = await tx.task.findMany({
          where: {
            orgId: input.orgId,
            projectId: input.projectId,
            taskListId: task.taskListId,
            stageId: dest.id,
            deletedAt: null,
          },
          select: { id: true },
          orderBy: [{ position: "asc" }, { id: "asc" }],
        });
        let index: number;
        try {
          index = resolveMoveIndex(
            destRows.map((row) => row.id),
            task.id,
            input.placement,
          );
        } catch (error) {
          if (error instanceof MoveAnchorError) {
            throw new AppError(
              ErrorCode.TASK_MOVE_ANCHOR_INVALID,
              "Move anchor is not in the destination column",
              400,
            );
          }
          throw error;
        }
        const destIds = compactMove(
          destRows.map((row) => row.id),
          task.id,
          index,
        );

        if (task.stageId !== dest.id) {
          const sourceRows = await tx.task.findMany({
            where: {
              orgId: input.orgId,
              projectId: input.projectId,
              taskListId: task.taskListId,
              stageId: task.stageId,
              deletedAt: null,
              id: { not: task.id },
            },
            select: { id: true },
            orderBy: [{ position: "asc" }, { id: "asc" }],
          });
          await Promise.all(
            sourceRows.map((row, position) =>
              tx.task.update({ where: { id: row.id }, data: { position } }),
            ),
          );
        }

        await Promise.all(
          destIds.map((id, position) =>
            tx.task.update({
              where: { id },
              data: {
                position,
                stageId: dest.id,
                // taskListId stays unchanged when changing stage
                ...(id === task.id
                  ? {
                      completedAt: dest.isDoneColumn
                        ? task.stageId === dest.id
                          ? (task.completedAt ?? input.now)
                          : input.now
                        : null,
                    }
                  : {}),
              },
            }),
          ),
        );

        const row = await tx.task.findFirst({
          where: { id: task.id },
          include: taskInclude,
        });
        if (input.audit) {
          await writeAuditLog(tx, input.audit);
        }
        return row ? toTaskRecord(row) : null;
      });
    },

    async listTaskHistory(orgId, taskId) {
      return listTaskHistory(prisma, orgId, taskId);
    },

    async writeAuditLog(input) {
      await writeAuditLog(prisma, input);
    },

    async countCommentsByTask(orgId, projectId) {
      const rows = await prisma.taskComment.groupBy({
        by: ["taskId"],
        where: {
          orgId,
          task: { orgId, projectId, deletedAt: null },
        },
        _count: { _all: true },
      });
      return new Map(rows.map((row) => [row.taskId, row._count._all]));
    },

    async sumLoggedSecondsByTask(orgId, projectId) {
      const rows = await prisma.timeEntry.groupBy({
        by: ["taskId"],
        where: {
          orgId,
          projectId,
          durationSeconds: { not: null },
        },
        _sum: { durationSeconds: true },
      });
      return new Map(rows.map((row) => [row.taskId, row._sum.durationSeconds ?? 0]));
    },

    async countCommentsForTaskIds(orgId, projectId, taskIds) {
      if (taskIds.length === 0) {
        return new Map();
      }
      const rows = await prisma.taskComment.groupBy({
        by: ["taskId"],
        where: {
          orgId,
          taskId: { in: taskIds },
          task: { orgId, projectId, deletedAt: null },
        },
        _count: { _all: true },
      });
      return new Map(rows.map((row) => [row.taskId, row._count._all]));
    },

    async sumLoggedSecondsForTaskIds(orgId, projectId, taskIds) {
      if (taskIds.length === 0) {
        return new Map();
      }
      const rows = await prisma.timeEntry.groupBy({
        by: ["taskId"],
        where: {
          orgId,
          projectId,
          taskId: { in: taskIds },
          durationSeconds: { not: null },
        },
        _sum: { durationSeconds: true },
      });
      return new Map(rows.map((row) => [row.taskId, row._sum.durationSeconds ?? 0]));
    },

    async listAssigneesByTask(orgId, projectId) {
      const rows = await prisma.taskAssignee.findMany({
        where: {
          orgId,
          task: { orgId, projectId, deletedAt: null },
        },
        orderBy: [{ assignedAt: "asc" }, { userId: "asc" }],
        select: { taskId: true, userId: true },
      });
      const map = new Map<string, string[]>();
      for (const row of rows) {
        const list = map.get(row.taskId);
        if (list) {
          list.push(row.userId);
        } else {
          map.set(row.taskId, [row.userId]);
        }
      }
      return map;
    },

    async countCommentsForTask(orgId, projectId, taskId) {
      return prisma.taskComment.count({
        where: {
          orgId,
          taskId,
          task: { orgId, projectId, deletedAt: null },
        },
      });
    },

    async sumLoggedSecondsForTask(orgId, projectId, taskId) {
      const row = await prisma.timeEntry.aggregate({
        where: {
          orgId,
          projectId,
          taskId,
          durationSeconds: { not: null },
        },
        _sum: { durationSeconds: true },
      });
      return row._sum.durationSeconds ?? 0;
    },

    async listLabels(orgId, projectId) {
      return prisma.label.findMany({
        where: { orgId, projectId },
        select: labelSelect,
        orderBy: { name: "asc" },
      });
    },

    async createLabel(input) {
      return prisma.label.create({
        data: input,
        select: labelSelect,
      });
    },

    async findLabel(orgId, projectId, labelId) {
      return prisma.label.findFirst({
        where: { id: labelId, orgId, projectId },
        select: labelSelect,
      });
    },

    async countTasksUsingLabel(orgId, projectId, labelId) {
      return prisma.taskLabel.count({
        where: {
          orgId,
          labelId,
          task: { orgId, projectId, deletedAt: null },
        },
      });
    },

    async deleteLabel(orgId, projectId, labelId) {
      return prisma.$transaction(async (tx) => {
        const existing = await tx.label.findFirst({
          where: { id: labelId, orgId, projectId },
          select: labelSelect,
        });
        if (!existing) {
          return null;
        }
        await tx.taskLabel.deleteMany({ where: { orgId, labelId } });
        await tx.label.delete({ where: { id: labelId } });
        return existing;
      });
    },

    async findLabelsByIds(orgId, projectId, ids) {
      if (ids.length === 0) {
        return [];
      }
      return prisma.label.findMany({
        where: { orgId, projectId, id: { in: ids } },
        select: labelSelect,
      });
    },
  };
}
