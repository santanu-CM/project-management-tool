import type { OrgRole, TaskPriority } from "@prisma/client";
import type { Clock } from "../../lib/crypto.js";
import { AppError, ErrorCode } from "../../errors.js";
import { AuditAction, toPublicHistoryEntry } from "../../lib/audit.js";
import { sanitizeDescriptionHtml } from "../../lib/html.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import { formatCalendarDate, parseCalendarDate } from "./tasks.dates.js";
import type { TaskEventPublisher } from "./tasks.events.js";
import { isPermutation } from "./tasks.order.js";
import type { MovePlacement } from "./tasks.order.js";
import { DEFAULT_BOARD_COLUMN_LIMIT } from "./tasks.schemas.js";
import { isTaskNestingDbError, type LabelRecord, type StageRecord, type TaskListRecord, type TaskRecord, type TasksRepository } from "./tasks.repository.js";

const MAX_ASSIGNEES = 25;

function canSeeAllProjects(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canWriteLists(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canCreateTasks(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member" || role === "client";
}

function canWriteTasks(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member";
}

function canBeAssignee(role: OrgRole, isProjectMember: boolean): boolean {
  return isProjectMember || role === "admin" || role === "manager";
}

function toPublicStage(list: StageRecord) {
  return {
    id: list.id,
    orgId: list.orgId,
    projectId: list.projectId,
    name: list.name,
    position: list.position,
    isDoneColumn: list.isDoneColumn,
    createdAt: list.createdAt.toISOString(),
    updatedAt: list.updatedAt.toISOString(),
  };
}

function toPublicTaskList(list: TaskListRecord) {
  return {
    id: list.id,
    orgId: list.orgId,
    projectId: list.projectId,
    name: list.name,
    position: list.position,
    createdAt: list.createdAt.toISOString(),
    updatedAt: list.updatedAt.toISOString(),
  };
}

function toPublicLabel(label: LabelRecord) {
  return {
    id: label.id,
    orgId: label.orgId,
    projectId: label.projectId,
    name: label.name,
    color: label.color,
  };
}

function toPublicTask(
  task: TaskRecord,
  aggregates?: { commentCount?: number; loggedSeconds?: number },
) {
  return {
    id: task.id,
    orgId: task.orgId,
    projectId: task.projectId,
    stageId: task.stageId,
    taskListId: task.taskListId,
    parentTaskId: task.parentTaskId,
    number: task.number,
    title: task.title,
    description: task.description,
    priority: task.priority,
    position: task.position,
    assigneeUserIds: task.assigneeUserIds,
    createdByUserId: task.createdByUserId,
    dueDate: formatCalendarDate(task.dueDate),
    startDate: formatCalendarDate(task.startDate),
    endDate: formatCalendarDate(task.endDate),
    completedAt: task.completedAt ? task.completedAt.toISOString() : null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    labels: task.labels.map(toPublicLabel),
    commentCount: aggregates?.commentCount ?? 0,
    loggedSeconds: aggregates?.loggedSeconds ?? 0,
  };
}

type Actor = { orgId: string; projectId: string; userId: string; role: OrgRole };

type FieldChange = { field: string; from?: unknown; to?: unknown };

function labelNames(task: TaskRecord): string[] {
  return [...task.labels.map((label) => label.name)].sort();
}

function sameStringList(left: string[], right: string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}

function taskFieldChanges(
  before: TaskRecord,
  input: {
    title?: string;
    description?: string;
    taskListId?: string;
    assigneeUserIds?: string[];
    dueDate?: Date | null;
    startDate?: Date | null;
    priority?: TaskPriority;
    labelIds?: string[];
  },
  afterLabels: string[],
): FieldChange[] {
  const changes: FieldChange[] = [];
  if (input.title !== undefined && input.title !== before.title) {
    changes.push({ field: "title", from: before.title, to: input.title });
  }
  if (input.description !== undefined && input.description !== before.description) {
    changes.push({ field: "description" });
  }
  if (input.taskListId !== undefined && input.taskListId !== before.taskListId) {
    changes.push({ field: "taskListId", from: before.taskListId, to: input.taskListId });
  }
  if (input.assigneeUserIds !== undefined) {
    const fromSorted = [...before.assigneeUserIds].sort();
    const toSorted = [...input.assigneeUserIds].sort();
    if (!sameStringList(fromSorted, toSorted)) {
      changes.push({ field: "assigneeUserIds", from: before.assigneeUserIds, to: input.assigneeUserIds });
    }
  }
  if (input.dueDate !== undefined) {
    const from = formatCalendarDate(before.dueDate);
    const to = formatCalendarDate(input.dueDate);
    if (from !== to) {
      changes.push({ field: "dueDate", from, to });
    }
  }
  if (input.startDate !== undefined) {
    const from = formatCalendarDate(before.startDate);
    const to = formatCalendarDate(input.startDate);
    if (from !== to) {
      changes.push({ field: "startDate", from, to });
    }
  }
  if (input.priority !== undefined && input.priority !== before.priority) {
    changes.push({ field: "priority", from: before.priority, to: input.priority });
  }
  if (input.labelIds) {
    const from = labelNames(before);
    if (!sameStringList(from, afterLabels)) {
      changes.push({ field: "labels", from, to: afterLabels });
    }
  }
  return changes;
}

export class TasksService {
  constructor(
    private readonly repo: TasksRepository,
    private readonly events: TaskEventPublisher,
    private readonly clock: Clock,
    private readonly notifications?: Pick<NotificationsService, "createTaskAssigned">,
  ) {}

  async listStages(actor: Actor) {
    await this.requireVisibleProject(actor);
    const rows = await this.repo.listStages(actor.orgId, actor.projectId);
    return rows.map(toPublicStage);
  }

  async createStage(actor: Actor, input: { name: string; isDoneColumn?: boolean; bodyOrgId?: string }) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireListWrite(actor.role);
    const row = await this.repo.createStage({
      orgId: actor.orgId,
      projectId: actor.projectId,
      name: input.name,
      isDoneColumn: input.isDoneColumn ?? false,
    });
    return toPublicStage(row);
  }

  async patchStage(
    actor: Actor,
    stageId: string,
    input: { name?: string; isDoneColumn?: boolean; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireListWrite(actor.role);
    const updated = await this.repo.updateStage({
      orgId: actor.orgId,
      projectId: actor.projectId,
      stageId,
      name: input.name,
      isDoneColumn: input.isDoneColumn,
    });
    if (!updated) {
      throw new AppError(ErrorCode.STAGE_NOT_FOUND, "Stage not found", 404);
    }
    return toPublicStage(updated);
  }

  async deleteStage(actor: Actor, stageId: string) {
    await this.requireVisibleProject(actor);
    this.requireListWrite(actor.role);
    const list = await this.repo.findStage(actor.orgId, actor.projectId, stageId);
    if (!list) {
      throw new AppError(ErrorCode.STAGE_NOT_FOUND, "Stage not found", 404);
    }
    const remaining = await this.repo.countStages(actor.orgId, actor.projectId);
    if (remaining <= 1) {
      throw new AppError(ErrorCode.STAGE_LAST_REMAINING, "Cannot delete the last stage", 409);
    }
    const live = await this.repo.countLiveTasksInStage(actor.orgId, actor.projectId, stageId);
    if (live > 0) {
      throw new AppError(
        ErrorCode.STAGE_NOT_EMPTY,
        `Stage still has ${live} live task(s) across task lists`,
        409,
      );
    }
    await this.repo.deleteStage(actor.orgId, actor.projectId, stageId);
    return { deleted: true };
  }

  async reorderStages(actor: Actor, input: { orderedIds: string[]; bodyOrgId?: string }) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireListWrite(actor.role);
    const lists = await this.repo.listStages(actor.orgId, actor.projectId);
    if (!isPermutation(input.orderedIds, lists.map((row) => row.id))) {
      throw new AppError(ErrorCode.STAGE_REORDER_MISMATCH, "orderedIds must list every stage once", 400);
    }
    const rows = await this.repo.reorderStages(actor.orgId, actor.projectId, input.orderedIds);
    return rows.map(toPublicStage);
  }

  async listTaskLists(actor: Actor) {
    await this.requireVisibleProject(actor);
    const rows = await this.repo.listTaskLists(actor.orgId, actor.projectId);
    return rows.map(toPublicTaskList);
  }

  async createTaskList(actor: Actor, input: { name: string; bodyOrgId?: string }) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireListWrite(actor.role);
    const row = await this.repo.createTaskList({
      orgId: actor.orgId,
      projectId: actor.projectId,
      name: input.name,
    });
    return toPublicTaskList(row);
  }

  async patchTaskList(actor: Actor, taskListId: string, input: { name?: string; bodyOrgId?: string }) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireListWrite(actor.role);
    const updated = await this.repo.updateTaskList({
      orgId: actor.orgId,
      projectId: actor.projectId,
      taskListId,
      name: input.name,
    });
    if (!updated) {
      throw new AppError(ErrorCode.TASK_LIST_NOT_FOUND, "Task list not found", 404);
    }
    return toPublicTaskList(updated);
  }

  async deleteTaskList(actor: Actor, taskListId: string) {
    await this.requireVisibleProject(actor);
    this.requireListWrite(actor.role);
    const list = await this.repo.findTaskList(actor.orgId, actor.projectId, taskListId);
    if (!list) {
      throw new AppError(ErrorCode.TASK_LIST_NOT_FOUND, "Task list not found", 404);
    }
    const remaining = await this.repo.countTaskLists(actor.orgId, actor.projectId);
    if (remaining <= 1) {
      throw new AppError(ErrorCode.TASK_LIST_LAST_REMAINING, "Cannot delete the last task list", 409);
    }
    const live = await this.repo.countLiveTasksInTaskList(actor.orgId, actor.projectId, taskListId);
    if (live > 0) {
      throw new AppError(ErrorCode.TASK_LIST_NOT_EMPTY, "Task list still has tasks", 409);
    }
    await this.repo.deleteTaskList(actor.orgId, actor.projectId, taskListId);
    return { deleted: true };
  }

  async reorderTaskLists(actor: Actor, input: { orderedIds: string[]; bodyOrgId?: string }) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireListWrite(actor.role);
    const lists = await this.repo.listTaskLists(actor.orgId, actor.projectId);
    if (!isPermutation(input.orderedIds, lists.map((row) => row.id))) {
      throw new AppError(
        ErrorCode.TASK_LIST_REORDER_MISMATCH,
        "orderedIds must list every task list once",
        400,
      );
    }
    const rows = await this.repo.reorderTaskLists(actor.orgId, actor.projectId, input.orderedIds);
    return rows.map(toPublicTaskList);
  }

  async getBoard(
    actor: Actor,
    input: { taskListId?: string | null; limitPerColumn?: number } = {},
  ) {
    await this.requireVisibleProject(actor);
    const filterTaskListId = input.taskListId ?? null;
    const limitPerColumn = input.limitPerColumn ?? DEFAULT_BOARD_COLUMN_LIMIT;
    if (filterTaskListId) {
      const taskList = await this.repo.findTaskList(actor.orgId, actor.projectId, filterTaskListId);
      if (!taskList) {
        throw new AppError(ErrorCode.TASK_LIST_NOT_FOUND, "Task list not found", 404);
      }
    }
    const [lists, labels, countsByStage] = await Promise.all([
      this.repo.listStages(actor.orgId, actor.projectId),
      this.repo.listLabels(actor.orgId, actor.projectId),
      this.repo.countTasksByStage(actor.orgId, actor.projectId, filterTaskListId),
    ]);

    const columns = await Promise.all(
      lists.map(async (list) => {
        const page = await this.repo.listBoardColumnTasks(actor.orgId, actor.projectId, {
          stageId: list.id,
          taskListId: filterTaskListId,
          limit: limitPerColumn,
          offset: 0,
        });
        const taskCount = countsByStage.get(list.id) ?? page.total;
        const loaded = page.rows.length;
        return {
          stage: list,
          rows: page.rows,
          taskCount,
          hasMore: loaded < taskCount,
          nextOffset: loaded,
        };
      }),
    );

    const loadedIds = columns.flatMap((column) => column.rows.map((row) => row.id));
    const [commentCounts, loggedSeconds] = await Promise.all([
      this.repo.countCommentsForTaskIds(actor.orgId, actor.projectId, loadedIds),
      this.repo.sumLoggedSecondsForTaskIds(actor.orgId, actor.projectId, loadedIds),
    ]);

    return {
      lists: columns.map((column) => ({
        ...toPublicStage(column.stage),
        tasks: column.rows.map((task) =>
          toPublicTask(task, {
            commentCount: commentCounts.get(task.id) ?? 0,
            loggedSeconds: loggedSeconds.get(task.id) ?? 0,
          }),
        ),
        taskCount: column.taskCount,
        hasMore: column.hasMore,
        nextOffset: column.nextOffset,
      })),
      labels: labels.map(toPublicLabel),
      limitPerColumn,
    };
  }

  async listBoardColumnTasks(
    actor: Actor,
    input: {
      stageId: string;
      taskListId?: string | null;
      limit: number;
      offset: number;
    },
  ) {
    await this.requireVisibleProject(actor);
    const stage = await this.repo.findStage(actor.orgId, actor.projectId, input.stageId);
    if (!stage) {
      throw new AppError(ErrorCode.STAGE_NOT_FOUND, "Stage not found", 404);
    }
    if (input.taskListId) {
      const taskList = await this.repo.findTaskList(actor.orgId, actor.projectId, input.taskListId);
      if (!taskList) {
        throw new AppError(ErrorCode.TASK_LIST_NOT_FOUND, "Task list not found", 404);
      }
    }
    const page = await this.repo.listBoardColumnTasks(actor.orgId, actor.projectId, {
      stageId: input.stageId,
      taskListId: input.taskListId ?? null,
      limit: input.limit,
      offset: input.offset,
    });
    const taskIds = page.rows.map((row) => row.id);
    const [commentCounts, loggedSeconds] = await Promise.all([
      this.repo.countCommentsForTaskIds(actor.orgId, actor.projectId, taskIds),
      this.repo.sumLoggedSecondsForTaskIds(actor.orgId, actor.projectId, taskIds),
    ]);
    const loadedEnd = input.offset + page.rows.length;
    return {
      stageId: input.stageId,
      tasks: page.rows.map((task) =>
        toPublicTask(task, {
          commentCount: commentCounts.get(task.id) ?? 0,
          loggedSeconds: loggedSeconds.get(task.id) ?? 0,
        }),
      ),
      taskCount: page.total,
      hasMore: loadedEnd < page.total,
      nextOffset: loadedEnd,
      page: { limit: input.limit, offset: input.offset, total: page.total },
    };
  }

  async listTasks(
    actor: Actor,
    query: {
      limit: number;
      offset: number;
      taskListId?: string;
      stageId?: string;
      parentTaskId?: string;
      assignee?: "unassigned" | string;
      priority?: TaskPriority;
      due?: "overdue" | "hasDate" | "none";
      today?: string;
      sort: "title" | "dueDate" | "priority" | "position";
      sortDir: "asc" | "desc";
    },
  ) {
    await this.requireVisibleProject(actor);
    if (query.taskListId) {
      const taskList = await this.repo.findTaskList(actor.orgId, actor.projectId, query.taskListId);
      if (!taskList) {
        throw new AppError(ErrorCode.TASK_LIST_NOT_FOUND, "Task list not found", 404);
      }
    }
    if (query.stageId) {
      const stage = await this.repo.findStage(actor.orgId, actor.projectId, query.stageId);
      if (!stage) {
        throw new AppError(ErrorCode.STAGE_NOT_FOUND, "Stage not found", 404);
      }
    }
    if (query.parentTaskId) {
      const parent = await this.repo.findTask(actor.orgId, actor.projectId, query.parentTaskId);
      if (!parent) {
        throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
      }
    }
    if (query.assignee && query.assignee !== "unassigned") {
      const member = await this.repo.findOrgMember(actor.orgId, query.assignee);
      if (!member) {
        throw new AppError(ErrorCode.ORG_MEMBER_NOT_FOUND, "Assignee is not an organization member", 404);
      }
    }

    const [stages, page] = await Promise.all([
      this.repo.listStages(actor.orgId, actor.projectId),
      this.repo.listTasksPage(actor.orgId, actor.projectId, {
        limit: query.limit,
        offset: query.offset,
        taskListId: query.taskListId,
        stageId: query.stageId,
        parentTaskId: query.parentTaskId,
        assignee: query.assignee,
        priority: query.priority,
        due: query.due,
        today: query.today ? parseCalendarDate(query.today) : undefined,
        sort: query.sort,
        sortDir: query.sortDir,
      }),
    ]);

    const taskIds = page.rows.map((row) => row.id);
    const [commentCounts, loggedSeconds] = await Promise.all([
      this.repo.countCommentsForTaskIds(actor.orgId, actor.projectId, taskIds),
      this.repo.sumLoggedSecondsForTaskIds(actor.orgId, actor.projectId, taskIds),
    ]);

    return {
      tasks: page.rows.map((task) =>
        toPublicTask(task, {
          commentCount: commentCounts.get(task.id) ?? 0,
          loggedSeconds: loggedSeconds.get(task.id) ?? 0,
        }),
      ),
      stages: stages.map(toPublicStage),
      page: { limit: query.limit, offset: query.offset, total: page.total },
    };
  }

  async getTask(actor: Actor, taskId: string) {
    await this.requireVisibleProject(actor);
    const task = await this.repo.findTask(actor.orgId, actor.projectId, taskId);
    if (!task) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    return this.toPublicTaskWithAggregates(actor, task);
  }

  async listTaskHistory(actor: Actor, taskId: string) {
    await this.requireVisibleProject(actor);
    const task = await this.repo.findTask(actor.orgId, actor.projectId, taskId);
    if (!task) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    const rows = await this.repo.listTaskHistory(actor.orgId, taskId);
    return rows.map(toPublicHistoryEntry);
  }

  async createTask(
    actor: Actor,
    input: {
      title: string;
      stageId: string;
      taskListId: string;
      description?: string;
      parentTaskId?: string;
      assigneeUserIds?: string[];
      dueDate?: string | null;
      priority?: TaskPriority;
      labelIds?: string[];
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireTaskCreate(actor.role);
    const stage = await this.repo.findStage(actor.orgId, actor.projectId, input.stageId);
    if (!stage) {
      throw new AppError(ErrorCode.STAGE_NOT_FOUND, "Stage not found", 404);
    }
    let taskListId = input.taskListId;
    if (input.parentTaskId) {
      const parent = await this.requireValidParent(actor, input.parentTaskId);
      taskListId = parent.taskListId;
    } else {
      const taskList = await this.repo.findTaskList(actor.orgId, actor.projectId, input.taskListId);
      if (!taskList) {
        throw new AppError(ErrorCode.TASK_LIST_NOT_FOUND, "Task list not found", 404);
      }
    }
    await this.requireLabels(actor, input.labelIds ?? []);
    const assigneeUserIds = await this.requireAssignees(actor, input.assigneeUserIds ?? []);
    const dueDate = input.dueDate ? parseCalendarDate(input.dueDate) : input.dueDate === null ? null : null;
    const now = this.clock.now();
    let created: TaskRecord;
    try {
      created = await this.repo.createTask({
        orgId: actor.orgId,
        projectId: actor.projectId,
        stageId: input.stageId,
        taskListId,
        parentTaskId: input.parentTaskId ?? null,
        title: input.title,
        description: sanitizeDescriptionHtml(input.description ?? ""),
        priority: input.priority ?? "none",
        assigneeUserIds,
        assignedByUserId: actor.userId,
        createdByUserId: actor.userId,
        dueDate,
        labelIds: input.labelIds ?? [],
        completedAt: stage.isDoneColumn ? now : null,
        audit: {
          orgId: actor.orgId,
          actorUserId: actor.userId,
          action: AuditAction.TASK_CREATED,
          resourceType: "task",
          resourceId: null,
          metadata: {
            title: input.title,
            ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
          },
        },
      });
    } catch (error) {
      if (isTaskNestingDbError(error)) {
        throw new AppError(ErrorCode.TASK_NESTING_NOT_ALLOWED, "Subtasks cannot be nested", 400);
      }
      throw error;
    }
    await this.publishCreated(actor, created);
    return this.toPublicTaskWithAggregates(actor, created);
  }

  async patchTask(
    actor: Actor,
    taskId: string,
    input: {
      title?: string;
      description?: string;
      taskListId?: string;
      assigneeUserIds?: string[];
      dueDate?: string | null;
      startDate?: string | null;
      priority?: TaskPriority;
      labelIds?: string[];
      bodyOrgId?: string;
    },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    const existing = await this.repo.findTask(actor.orgId, actor.projectId, taskId);
    if (!existing) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    this.requireTaskMutate(actor, existing);
    if (input.taskListId !== undefined && input.taskListId !== existing.taskListId) {
      const taskList = await this.repo.findTaskList(actor.orgId, actor.projectId, input.taskListId);
      if (!taskList) {
        throw new AppError(ErrorCode.TASK_LIST_NOT_FOUND, "Task list not found", 404);
      }
    }
    if (input.labelIds) {
      await this.requireLabels(actor, input.labelIds);
    }
    const assigneeUserIds =
      input.assigneeUserIds === undefined
        ? undefined
        : await this.requireAssignees(actor, input.assigneeUserIds);
    const dueDate =
      input.dueDate === undefined
        ? undefined
        : input.dueDate === null
          ? null
          : parseCalendarDate(input.dueDate);
    const startDate =
      input.startDate === undefined
        ? undefined
        : input.startDate === null
          ? null
          : parseCalendarDate(input.startDate);
    const description =
      input.description === undefined ? undefined : sanitizeDescriptionHtml(input.description);
    const afterLabels = input.labelIds
      ? (await this.repo.findLabelsByIds(actor.orgId, actor.projectId, [...new Set(input.labelIds)]))
          .map((label) => label.name)
          .sort()
      : labelNames(existing);
    const changes = taskFieldChanges(
      existing,
      {
        title: input.title,
        description,
        taskListId: input.taskListId,
        assigneeUserIds,
        dueDate,
        startDate,
        priority: input.priority,
        labelIds: input.labelIds,
      },
      afterLabels,
    );
    const updated = await this.repo.updateTask({
      orgId: actor.orgId,
      projectId: actor.projectId,
      taskId,
      title: input.title,
      description,
      taskListId: input.taskListId,
      assigneeUserIds,
      assignedByUserId: actor.userId,
      dueDate,
      startDate,
      priority: input.priority,
      labelIds: input.labelIds,
      ...(changes.length > 0
        ? {
            audit: {
              orgId: actor.orgId,
              actorUserId: actor.userId,
              action: AuditAction.TASK_UPDATED,
              resourceType: "task",
              resourceId: taskId,
              taskId,
              metadata: { changes },
            },
          }
        : {}),
    });
    if (!updated) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    await this.publishUpdated(actor, existing, updated, "updated");
    return this.toPublicTaskWithAggregates(actor, updated);
  }

  async deleteTask(actor: Actor, taskId: string) {
    await this.requireVisibleProject(actor);
    this.requireTaskWrite(actor.role);
    const existing = await this.repo.findTask(actor.orgId, actor.projectId, taskId);
    if (!existing) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    const deleted = await this.repo.softDeleteTask(actor.orgId, actor.projectId, taskId, this.clock.now(), {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      action: AuditAction.TASK_DELETED,
      resourceType: "task",
      resourceId: taskId,
      taskId,
      metadata: { title: existing.title },
    });
    if (!deleted) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    await this.events.taskUpdated({
      orgId: deleted.orgId,
      projectId: deleted.projectId,
      taskId: deleted.id,
      stageId: deleted.stageId,
      title: deleted.title,
      actorUserId: actor.userId,
      change: "deleted",
      occurredAt: this.clock.now(),
    });
    return { deleted: true };
  }

  async moveTask(
    actor: Actor,
    taskId: string,
    input: { stageId: string; placement: MovePlacement; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    const existing = await this.repo.findTask(actor.orgId, actor.projectId, taskId);
    if (!existing) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    this.requireTaskMutate(actor, existing);
    const dest = await this.repo.findStage(actor.orgId, actor.projectId, input.stageId);
    if (!dest) {
      throw new AppError(ErrorCode.STAGE_NOT_FOUND, "Stage not found", 404);
    }
    const listChanged = existing.stageId !== dest.id;
    const source = listChanged
      ? await this.repo.findStage(actor.orgId, actor.projectId, existing.stageId)
      : null;
    let moved: TaskRecord | null;
    try {
      moved = await this.repo.moveTask({
        orgId: actor.orgId,
        projectId: actor.projectId,
        taskId,
        destStageId: input.stageId,
        placement: input.placement,
        now: this.clock.now(),
        ...(listChanged
          ? {
              audit: {
                orgId: actor.orgId,
                actorUserId: actor.userId,
                action: AuditAction.TASK_MOVED,
                resourceType: "task",
                resourceId: taskId,
                taskId,
                metadata: {
                  fromStageId: existing.stageId,
                  fromName: source?.name ?? existing.stageId,
                  toStageId: dest.id,
                  toName: dest.name,
                },
              },
            }
          : {}),
      });
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw error;
    }
    if (!moved) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    await this.events.taskUpdated({
      orgId: moved.orgId,
      projectId: moved.projectId,
      taskId: moved.id,
      stageId: moved.stageId,
      title: moved.title,
      actorUserId: actor.userId,
      change: "moved",
      occurredAt: this.clock.now(),
    });
    return this.toPublicTaskWithAggregates(actor, moved);
  }

  async listLabels(actor: Actor) {
    await this.requireVisibleProject(actor);
    const rows = await this.repo.listLabels(actor.orgId, actor.projectId);
    return rows.map(toPublicLabel);
  }

  async createLabel(actor: Actor, input: { name: string; color?: string; bodyOrgId?: string }) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    // Project-level: admin|manager only - not gated by task ownership.
    this.requireListWrite(actor.role);
    const row = await this.repo.createLabel({
      orgId: actor.orgId,
      projectId: actor.projectId,
      name: input.name,
      color: input.color ?? "#185ae8",
    });
    return toPublicLabel(row);
  }

  async deleteLabel(actor: Actor, labelId: string) {
    await this.requireVisibleProject(actor);
    this.requireListWrite(actor.role);
    const existing = await this.repo.findLabel(actor.orgId, actor.projectId, labelId);
    if (!existing) {
      throw new AppError(ErrorCode.LABEL_NOT_FOUND, "Label not found", 404);
    }
    const removedFromTaskCount = await this.repo.countTasksUsingLabel(
      actor.orgId,
      actor.projectId,
      labelId,
    );
    const deleted = await this.repo.deleteLabel(actor.orgId, actor.projectId, labelId);
    if (!deleted) {
      throw new AppError(ErrorCode.LABEL_NOT_FOUND, "Label not found", 404);
    }
    return {
      ...toPublicLabel(deleted),
      removedFromTaskCount,
    };
  }

  private async toPublicTaskWithAggregates(actor: Actor, task: TaskRecord) {
    const [commentCount, loggedSeconds] = await Promise.all([
      this.repo.countCommentsForTask(actor.orgId, actor.projectId, task.id),
      this.repo.sumLoggedSecondsForTask(actor.orgId, actor.projectId, task.id),
    ]);
    return toPublicTask(task, { commentCount, loggedSeconds });
  }

  private async requireVisibleProject(actor: Actor) {
    const project = await this.repo.findProject(actor.orgId, actor.projectId);
    if (!project) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    if (canSeeAllProjects(actor.role)) {
      return project;
    }
    const membership = await this.repo.findProjectMember(actor.orgId, actor.projectId, actor.userId);
    if (!membership) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    return project;
  }

  private requireListWrite(role: OrgRole) {
    if (!canWriteLists(role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }

  private requireTaskCreate(role: OrgRole) {
    if (!canCreateTasks(role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }

  private requireTaskWrite(role: OrgRole) {
    if (!canWriteTasks(role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }

  private requireTaskMutate(actor: Actor, task: TaskRecord) {
    if (canWriteTasks(actor.role)) {
      return;
    }
    if (actor.role === "client" && task.createdByUserId === actor.userId) {
      return;
    }
    throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
  }

  private async requireValidParent(actor: Actor, parentTaskId: string): Promise<TaskRecord> {
    const parent = await this.repo.findTask(actor.orgId, actor.projectId, parentTaskId);
    if (!parent) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Parent task not found", 404);
    }
    if (parent.parentTaskId) {
      throw new AppError(ErrorCode.TASK_NESTING_NOT_ALLOWED, "Subtasks cannot be nested", 400);
    }
    if (actor.role === "client") {
      this.requireTaskMutate(actor, parent);
    }
    return parent;
  }

  private async requireLabels(actor: Actor, labelIds: string[]) {
    if (labelIds.length === 0) {
      return;
    }
    const unique = [...new Set(labelIds)];
    const found = await this.repo.findLabelsByIds(actor.orgId, actor.projectId, unique);
    if (found.length !== unique.length) {
      throw new AppError(ErrorCode.LABEL_NOT_FOUND, "Label not found in this project", 404);
    }
  }

  private async requireAssignees(actor: Actor, assigneeUserIds: string[]): Promise<string[]> {
    const unique = [...new Set(assigneeUserIds)];
    if (unique.length > MAX_ASSIGNEES) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, `At most ${MAX_ASSIGNEES} assignees allowed`, 400);
    }
    for (const userId of unique) {
      const orgMember = await this.repo.findOrgMember(actor.orgId, userId);
      if (!orgMember) {
        throw new AppError(ErrorCode.USER_NOT_ORG_MEMBER, "User is not a member of this organization", 403);
      }
      const projectMember = await this.repo.findProjectMember(actor.orgId, actor.projectId, userId);
      if (!canBeAssignee(orgMember.role, Boolean(projectMember))) {
        throw new AppError(ErrorCode.TASK_ASSIGNEE_NOT_ALLOWED, "Assignee must belong to this project", 403);
      }
    }
    return unique;
  }

  private async publishCreated(actor: Actor, created: TaskRecord) {
    const occurredAt = this.clock.now();
    const project = await this.repo.findProject(created.orgId, created.projectId);
    const projectName = project?.name ?? "";
    await this.events.taskUpdated({
      orgId: created.orgId,
      projectId: created.projectId,
      taskId: created.id,
      stageId: created.stageId,
      title: created.title,
      actorUserId: actor.userId,
      change: "created",
      occurredAt,
    });
    for (const assigneeUserId of created.assigneeUserIds) {
      const email = (await this.repo.findUserEmail(assigneeUserId)) ?? "";
      if (this.notifications) {
        await this.notifications.createTaskAssigned({
          orgId: created.orgId,
          userId: assigneeUserId,
          taskId: created.id,
          projectId: created.projectId,
          title: created.title,
          projectName,
        });
      }
      await this.events.taskAssigned({
        orgId: created.orgId,
        projectId: created.projectId,
        projectName,
        taskId: created.id,
        title: created.title,
        assigneeUserId,
        email,
        assignedByUserId: actor.userId,
        dueDate: formatCalendarDate(created.dueDate),
        occurredAt,
      });
    }
  }

  private async publishUpdated(actor: Actor, before: TaskRecord, after: TaskRecord, change: "updated") {
    const occurredAt = this.clock.now();
    const project = await this.repo.findProject(after.orgId, after.projectId);
    const projectName = project?.name ?? "";
    await this.events.taskUpdated({
      orgId: after.orgId,
      projectId: after.projectId,
      taskId: after.id,
      stageId: after.stageId,
      title: after.title,
      actorUserId: actor.userId,
      change,
      occurredAt,
    });
    const beforeSet = new Set(before.assigneeUserIds);
    for (const assigneeUserId of after.assigneeUserIds) {
      if (beforeSet.has(assigneeUserId)) {
        continue;
      }
      const email = (await this.repo.findUserEmail(assigneeUserId)) ?? "";
      if (this.notifications) {
        await this.notifications.createTaskAssigned({
          orgId: after.orgId,
          userId: assigneeUserId,
          taskId: after.id,
          projectId: after.projectId,
          title: after.title,
          projectName,
        });
      }
      await this.events.taskAssigned({
        orgId: after.orgId,
        projectId: after.projectId,
        projectName,
        taskId: after.id,
        title: after.title,
        assigneeUserId,
        email,
        assignedByUserId: actor.userId,
        dueDate: formatCalendarDate(after.dueDate),
        occurredAt,
      });
    }
  }
}
