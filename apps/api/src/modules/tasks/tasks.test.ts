import { describe, expect, it } from "vitest";
import type { OrgRole, TaskPriority } from "@prisma/client";
import { AppError, ErrorCode } from "../../errors.js";
import { formatCalendarDate, parseCalendarDate } from "./tasks.dates.js";
import { noopTaskEventPublisher, type TaskEventPublisher } from "./tasks.events.js";
import { compactMove, resolveMoveIndex, MoveAnchorError } from "./tasks.order.js";
import type {
  BoardColumnPageQuery,
  CreateTaskInput,
  LabelRecord,
  ListTasksPageQuery,
  MemberRef,
  MoveTaskInput,
  ProjectRef,
  StageRecord,
  TaskListRecord,
  TaskRecord,
  TasksRepository,
  UpdateTaskInput,
} from "./tasks.repository.js";
import { TasksService } from "./tasks.service.js";
import { AuditAction, createMemoryAudits, type AuditWriteInput } from "../../lib/audit.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const OTHER_ORG = "00000000-0000-4000-8000-000000000012";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const HIDDEN_PROJECT = "00000000-0000-4000-8000-000000000023";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const CLIENT = "00000000-0000-4000-8000-000000000006";
const OUTSIDER = "00000000-0000-4000-8000-000000000004";
const LIST_TODO = "00000000-0000-4000-8000-000000000031";
const LIST_DONE = "00000000-0000-4000-8000-000000000032";
const TASK_LIST_GENERAL = "00000000-0000-4000-8000-000000000041";
const NOW = new Date("2026-09-14T12:00:00.000Z");

class RecordingPublisher implements TaskEventPublisher {
  assigned: Parameters<TaskEventPublisher["taskAssigned"]>[0][] = [];
  updated: Parameters<TaskEventPublisher["taskUpdated"]>[0][] = [];
  async taskAssigned(input: Parameters<TaskEventPublisher["taskAssigned"]>[0]) {
    this.assigned.push(input);
  }
  async taskUpdated(input: Parameters<TaskEventPublisher["taskUpdated"]>[0]) {
    this.updated.push(input);
  }
}

class FakeRepo implements TasksRepository {
  projects: ProjectRef[] = [{ id: PROJECT, orgId: ORG, name: "Seed" }];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [
    { orgId: ORG, projectId: PROJECT, userId: ADMIN, role: "admin" },
    { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" },
    { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" },
  ];
  orgMembers: MemberRef[] = [
    { userId: ADMIN, role: "admin" },
    { userId: MEMBER, role: "member" },
    { userId: CLIENT, role: "client" },
  ];
  emails = new Map<string, string>([
    [ADMIN, "admin-a@acme.example"],
    [MEMBER, "member-a@acme.example"],
  ]);
  lists: StageRecord[] = [];
  taskLists: TaskListRecord[] = [];
  tasks: TaskRecord[] = [];
  labels: LabelRecord[] = [];
  seq = 0;
  audits = createMemoryAudits();

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
    const row = this.projectMembers.find(
      (member) => member.orgId === orgId && member.projectId === projectId && member.userId === userId,
    );
    return row ? { userId: row.userId, role: row.role } : null;
  }
  async findOrgMember(orgId: string, userId: string) {
    void orgId;
    return this.orgMembers.find((row) => row.userId === userId) ?? null;
  }
  async findUserEmail(userId: string) {
    return this.emails.get(userId) ?? null;
  }
  async listStages(orgId: string, projectId: string) {
    return this.lists
      .filter((row) => row.orgId === orgId && row.projectId === projectId)
      .sort((a, b) => a.position - b.position);
  }
  async findStage(orgId: string, projectId: string, stageId: string) {
    return (
      this.lists.find((row) => row.id === stageId && row.orgId === orgId && row.projectId === projectId) ??
      null
    );
  }
  async createStage(input: { orgId: string; projectId: string; name: string; isDoneColumn: boolean }) {
    const position = this.lists.filter((row) => row.projectId === input.projectId).length;
    if (input.isDoneColumn) {
      for (const list of this.lists) {
        if (list.orgId === input.orgId && list.projectId === input.projectId) {
          list.isDoneColumn = false;
        }
      }
    }
    const row: StageRecord = {
      id: `list-${++this.seq}`,
      orgId: input.orgId,
      projectId: input.projectId,
      name: input.name,
      isDoneColumn: input.isDoneColumn,
      position,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.lists.push(row);
    return row;
  }
  async updateStage(input: {
    orgId: string;
    projectId: string;
    stageId: string;
    name?: string;
    isDoneColumn?: boolean;
  }) {
    const row = await this.findStage(input.orgId, input.projectId, input.stageId);
    if (!row) {
      return null;
    }
    if (input.name !== undefined) {
      row.name = input.name;
    }
    if (input.isDoneColumn === true) {
      for (const list of this.lists) {
        if (
          list.orgId === input.orgId &&
          list.projectId === input.projectId &&
          list.id !== row.id
        ) {
          list.isDoneColumn = false;
        }
      }
      row.isDoneColumn = true;
    } else if (input.isDoneColumn !== undefined) {
      row.isDoneColumn = input.isDoneColumn;
    }
    return row;
  }
  async countStages(orgId: string, projectId: string) {
    return this.lists.filter((row) => row.orgId === orgId && row.projectId === projectId).length;
  }
  async countLiveTasksInStage(orgId: string, projectId: string, stageId: string) {
    return this.tasks.filter(
      (row) =>
        row.orgId === orgId && row.projectId === projectId && row.stageId === stageId && !row.deletedAt,
    ).length;
  }
  async deleteStage(orgId: string, projectId: string, stageId: string) {
    const fallback = this.lists.find(
      (row) => row.orgId === orgId && row.projectId === projectId && row.id !== stageId,
    );
    if (!fallback) {
      return false;
    }
    for (const task of this.tasks) {
      if (
        task.orgId === orgId &&
        task.projectId === projectId &&
        task.stageId === stageId &&
        task.deletedAt
      ) {
        task.stageId = fallback.id;
      }
    }
    const index = this.lists.findIndex(
      (row) => row.id === stageId && row.orgId === orgId && row.projectId === projectId,
    );
    if (index === -1) {
      return false;
    }
    this.lists.splice(index, 1);
    return true;
  }
  async reorderStages(orgId: string, projectId: string, orderedIds: string[]) {
    orderedIds.forEach((id, position) => {
      const row = this.lists.find((list) => list.id === id && list.orgId === orgId && list.projectId === projectId);
      if (row) {
        row.position = position;
      }
    });
    return this.listStages(orgId, projectId);
  }
  async listTaskLists(orgId: string, projectId: string) {
    return this.taskLists
      .filter((row) => row.orgId === orgId && row.projectId === projectId)
      .sort((a, b) => a.position - b.position);
  }
  async findTaskList(orgId: string, projectId: string, taskListId: string) {
    return (
      this.taskLists.find(
        (row) => row.id === taskListId && row.orgId === orgId && row.projectId === projectId,
      ) ?? null
    );
  }
  async createTaskList(input: { orgId: string; projectId: string; name: string }) {
    const position = this.taskLists.filter((row) => row.projectId === input.projectId).length;
    const row: TaskListRecord = {
      id: `tl-${++this.seq}`,
      orgId: input.orgId,
      projectId: input.projectId,
      name: input.name,
      position,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.taskLists.push(row);
    return row;
  }
  async updateTaskList(input: { orgId: string; projectId: string; taskListId: string; name?: string }) {
    const row = await this.findTaskList(input.orgId, input.projectId, input.taskListId);
    if (!row) {
      return null;
    }
    if (input.name !== undefined) {
      row.name = input.name;
    }
    return row;
  }
  async countTaskLists(orgId: string, projectId: string) {
    return this.taskLists.filter((row) => row.orgId === orgId && row.projectId === projectId).length;
  }
  async countLiveTasksInTaskList(orgId: string, projectId: string, taskListId: string) {
    return this.tasks.filter(
      (row) =>
        row.orgId === orgId &&
        row.projectId === projectId &&
        row.taskListId === taskListId &&
        !row.deletedAt,
    ).length;
  }
  async deleteTaskList(orgId: string, projectId: string, taskListId: string) {
    const index = this.taskLists.findIndex(
      (row) => row.id === taskListId && row.orgId === orgId && row.projectId === projectId,
    );
    if (index === -1) {
      return false;
    }
    this.taskLists.splice(index, 1);
    return true;
  }
  async reorderTaskLists(orgId: string, projectId: string, orderedIds: string[]) {
    orderedIds.forEach((id, position) => {
      const row = this.taskLists.find(
        (list) => list.id === id && list.orgId === orgId && list.projectId === projectId,
      );
      if (row) {
        row.position = position;
      }
    });
    return this.listTaskLists(orgId, projectId);
  }
  async listTasks(orgId: string, projectId: string, filterTaskListId?: string | null) {
    return this.tasks
      .filter(
        (row) =>
          row.orgId === orgId &&
          row.projectId === projectId &&
          !row.deletedAt &&
          (!filterTaskListId || row.taskListId === filterTaskListId),
      )
      .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  }
  async listTasksPage(
    orgId: string,
    projectId: string,
    query: ListTasksPageQuery,
  ) {
    const stageById = new Map(this.lists.map((row) => [row.id, row]));
    let all = this.tasks.filter(
      (row) => row.orgId === orgId && row.projectId === projectId && !row.deletedAt,
    );
    if (query.taskListId) {
      all = all.filter((row) => row.taskListId === query.taskListId);
    }
    if (query.stageId) {
      all = all.filter((row) => row.stageId === query.stageId);
    }
    if (query.parentTaskId) {
      all = all.filter((row) => row.parentTaskId === query.parentTaskId);
    }
    if (query.priority) {
      all = all.filter((row) => row.priority === query.priority);
    }
    if (query.assignee === "unassigned") {
      all = all.filter((row) => row.assigneeUserIds.length === 0);
    } else if (query.assignee) {
      all = all.filter((row) => row.assigneeUserIds.includes(query.assignee!));
    }
    if (query.due === "none") {
      all = all.filter((row) => !row.dueDate);
    } else if (query.due === "hasDate") {
      all = all.filter((row) => Boolean(row.dueDate));
    } else if (query.due === "overdue" && query.today) {
      all = all.filter((row) => {
        const stage = stageById.get(row.stageId);
        return (
          Boolean(row.dueDate) &&
          row.dueDate! < query.today! &&
          !row.completedAt &&
          stage?.isDoneColumn === false
        );
      });
    }
    const rank: Record<string, number> = { none: 0, low: 1, medium: 2, high: 3, urgent: 4 };
    all.sort((a, b) => {
      const mul = query.sortDir === "asc" ? 1 : -1;
      let cmp = 0;
      if (query.sort === "title") {
        cmp = a.title.localeCompare(b.title);
      } else if (query.sort === "dueDate") {
        if (!a.dueDate && !b.dueDate) cmp = 0;
        else if (!a.dueDate) return 1;
        else if (!b.dueDate) return -1;
        else cmp = a.dueDate.getTime() - b.dueDate.getTime();
      } else if (query.sort === "priority") {
        cmp = (rank[a.priority] ?? 0) - (rank[b.priority] ?? 0);
      } else {
        const sa = stageById.get(a.stageId)?.position ?? 0;
        const sb = stageById.get(b.stageId)?.position ?? 0;
        cmp = sa - sb || a.position - b.position || a.number - b.number;
      }
      if (cmp !== 0) return cmp * (query.sort === "position" ? 1 : mul);
      return a.id.localeCompare(b.id);
    });
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listBoardColumnTasks(orgId: string, projectId: string, query: BoardColumnPageQuery) {
    const taskListPos = new Map(this.taskLists.map((row) => [row.id, row.position]));
    let all = this.tasks.filter(
      (row) =>
        row.orgId === orgId &&
        row.projectId === projectId &&
        row.stageId === query.stageId &&
        !row.deletedAt &&
        (!query.taskListId || row.taskListId === query.taskListId),
    );
    all.sort((a, b) => {
      if (!query.taskListId) {
        const la = taskListPos.get(a.taskListId) ?? 0;
        const lb = taskListPos.get(b.taskListId) ?? 0;
        if (la !== lb) {
          return la - lb;
        }
      }
      return a.position - b.position || a.id.localeCompare(b.id);
    });
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async countTasksByStage(orgId: string, projectId: string, filterTaskListId?: string | null) {
    const out = new Map<string, number>();
    for (const task of this.tasks) {
      if (
        task.orgId !== orgId ||
        task.projectId !== projectId ||
        task.deletedAt ||
        (filterTaskListId && task.taskListId !== filterTaskListId)
      ) {
        continue;
      }
      out.set(task.stageId, (out.get(task.stageId) ?? 0) + 1);
    }
    return out;
  }
  async findTask(orgId: string, projectId: string, taskId: string) {
    return (
      this.tasks.find(
        (row) => row.id === taskId && row.orgId === orgId && row.projectId === projectId && !row.deletedAt,
      ) ?? null
    );
  }
  async createTask(input: CreateTaskInput) {
    const siblings = this.tasks.filter(
      (row) =>
        row.taskListId === input.taskListId &&
        row.stageId === input.stageId &&
        row.projectId === input.projectId &&
        !row.deletedAt,
    );
    const row: TaskRecord = {
      id: `task-${++this.seq}`,
      orgId: input.orgId,
      projectId: input.projectId,
      stageId: input.stageId,
      taskListId: input.taskListId,
      parentTaskId: input.parentTaskId,
      number: this.tasks.filter((task) => task.orgId === input.orgId).length + 1,
      title: input.title,
      description: input.description,
      priority: input.priority,
      position: siblings.length,
      assigneeUserIds: input.assigneeUserIds,
      createdByUserId: input.createdByUserId,
      dueDate: input.dueDate,
      startDate: null,
      endDate: null,
      completedAt: input.completedAt,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
      labels: this.labels.filter((label) => input.labelIds.includes(label.id)),
    };
    this.tasks.push(row);
    if (input.audit) {
      await this.audits.write({ ...input.audit, orgId: input.orgId, resourceId: row.id, taskId: row.id });
    }
    return row;
  }
  async updateTask(input: UpdateTaskInput) {
    const row = await this.findTask(input.orgId, input.projectId, input.taskId);
    if (!row) {
      return null;
    }
    if (input.title !== undefined) {
      row.title = input.title;
    }
    if (input.description !== undefined) {
      row.description = input.description;
    }
    if (input.taskListId !== undefined && input.taskListId !== row.taskListId) {
      const dest = await this.findTaskList(input.orgId, input.projectId, input.taskListId);
      if (!dest) {
        return null;
      }
      const sourceSiblings = this.tasks
        .filter(
          (task) =>
            task.taskListId === row.taskListId &&
            task.stageId === row.stageId &&
            task.projectId === input.projectId &&
            !task.deletedAt &&
            task.id !== row.id,
        )
        .sort((a, b) => a.position - b.position);
      sourceSiblings.forEach((task, position) => {
        task.position = position;
      });
      const destSiblings = this.tasks.filter(
        (task) =>
          task.taskListId === input.taskListId &&
          task.stageId === row.stageId &&
          task.projectId === input.projectId &&
          !task.deletedAt &&
          task.id !== row.id,
      );
      row.taskListId = input.taskListId;
      row.position = destSiblings.length;
    }
    if (input.assigneeUserIds !== undefined) {
      row.assigneeUserIds = input.assigneeUserIds;
    }
    if (input.dueDate !== undefined) {
      row.dueDate = input.dueDate;
    }
    if (input.startDate !== undefined) {
      row.startDate = input.startDate;
    }
    if (input.priority !== undefined) {
      row.priority = input.priority;
    }
    if (input.labelIds) {
      row.labels = this.labels.filter((label) => input.labelIds!.includes(label.id));
    }
    if (input.audit) {
      await this.audits.write(input.audit);
    }
    return row;
  }
  async softDeleteTask(
    orgId: string,
    projectId: string,
    taskId: string,
    deletedAt: Date,
    audit?: AuditWriteInput,
  ) {
    const row = await this.findTask(orgId, projectId, taskId);
    if (!row) {
      return null;
    }
    row.deletedAt = deletedAt;
    if (audit) {
      await this.audits.write(audit);
    }
    return row;
  }
  async moveTask(input: MoveTaskInput) {
    const task = await this.findTask(input.orgId, input.projectId, input.taskId);
    const dest = await this.findStage(input.orgId, input.projectId, input.destStageId);
    if (!task || !dest) {
      return null;
    }
    const destOrdered = this.tasks
      .filter(
        (row) =>
          row.taskListId === task.taskListId &&
          row.stageId === dest.id &&
          row.projectId === input.projectId &&
          !row.deletedAt,
      )
      .sort((a, b) => a.position - b.position)
      .map((row) => row.id);
    let index: number;
    try {
      index = resolveMoveIndex(destOrdered, task.id, input.placement);
    } catch (error) {
      if (error instanceof MoveAnchorError) {
        throw new AppError(ErrorCode.TASK_MOVE_ANCHOR_INVALID, "Move anchor is not in the destination column", 400);
      }
      throw error;
    }
    const destIds = compactMove(destOrdered, task.id, index);
    if (task.stageId !== dest.id) {
      const source = this.tasks
        .filter(
          (row) =>
            row.taskListId === task.taskListId &&
            row.stageId === task.stageId &&
            row.projectId === input.projectId &&
            !row.deletedAt &&
            row.id !== task.id,
        )
        .sort((a, b) => a.position - b.position);
      source.forEach((row, position) => {
        row.position = position;
      });
    }
    destIds.forEach((id, position) => {
      const row = this.tasks.find((taskRow) => taskRow.id === id);
      if (!row) {
        return;
      }
      row.position = position;
      row.stageId = dest.id;
      if (id === task.id) {
        row.completedAt = dest.isDoneColumn
          ? task.stageId === dest.id
            ? (task.completedAt ?? input.now)
            : input.now
          : null;
      }
    });
    if (input.audit) {
      await this.audits.write(input.audit);
    }
    return task;
  }
  async listTaskHistory(orgId: string, taskId: string) {
    return this.audits.listTask(orgId, taskId);
  }
  async writeAuditLog(input: AuditWriteInput) {
    await this.audits.write(input);
  }
  commentCounts = new Map<string, number>();
  loggedSeconds = new Map<string, number>();
  async countCommentsByTask(orgId: string, projectId: string) {
    const out = new Map<string, number>();
    for (const task of this.tasks) {
      if (task.orgId !== orgId || task.projectId !== projectId || task.deletedAt) {
        continue;
      }
      out.set(task.id, this.commentCounts.get(task.id) ?? 0);
    }
    return out;
  }
  async sumLoggedSecondsByTask(orgId: string, projectId: string) {
    const out = new Map<string, number>();
    for (const task of this.tasks) {
      if (task.orgId !== orgId || task.projectId !== projectId || task.deletedAt) {
        continue;
      }
      out.set(task.id, this.loggedSeconds.get(task.id) ?? 0);
    }
    return out;
  }
  async countCommentsForTaskIds(orgId: string, projectId: string, taskIds: string[]) {
    const out = new Map<string, number>();
    for (const id of taskIds) {
      const task = await this.findTask(orgId, projectId, id);
      if (task) {
        out.set(id, this.commentCounts.get(id) ?? 0);
      }
    }
    return out;
  }
  async sumLoggedSecondsForTaskIds(orgId: string, projectId: string, taskIds: string[]) {
    const out = new Map<string, number>();
    for (const id of taskIds) {
      const task = await this.findTask(orgId, projectId, id);
      if (task) {
        out.set(id, this.loggedSeconds.get(id) ?? 0);
      }
    }
    return out;
  }
  async listAssigneesByTask(orgId: string, projectId: string) {
    const out = new Map<string, string[]>();
    for (const task of this.tasks) {
      if (task.orgId !== orgId || task.projectId !== projectId || task.deletedAt) {
        continue;
      }
      out.set(task.id, [...task.assigneeUserIds]);
    }
    return out;
  }
  async countCommentsForTask(orgId: string, projectId: string, taskId: string) {
    const task = await this.findTask(orgId, projectId, taskId);
    if (!task) {
      return 0;
    }
    return this.commentCounts.get(taskId) ?? 0;
  }
  async sumLoggedSecondsForTask(orgId: string, projectId: string, taskId: string) {
    const task = await this.findTask(orgId, projectId, taskId);
    if (!task) {
      return 0;
    }
    return this.loggedSeconds.get(taskId) ?? 0;
  }
  async listLabels(orgId: string, projectId: string) {
    return this.labels.filter((row) => row.orgId === orgId && row.projectId === projectId);
  }
  async createLabel(input: { orgId: string; projectId: string; name: string; color: string }) {
    const row: LabelRecord = { id: `label-${++this.seq}`, ...input };
    this.labels.push(row);
    return row;
  }
  async findLabel(orgId: string, projectId: string, labelId: string) {
    return this.labels.find((row) => row.id === labelId && row.orgId === orgId && row.projectId === projectId) ?? null;
  }
  async countTasksUsingLabel(orgId: string, projectId: string, labelId: string) {
    return this.tasks.filter(
      (task) =>
        task.orgId === orgId &&
        task.projectId === projectId &&
        !task.deletedAt &&
        task.labels.some((label) => label.id === labelId),
    ).length;
  }
  async deleteLabel(orgId: string, projectId: string, labelId: string) {
    const idx = this.labels.findIndex(
      (row) => row.id === labelId && row.orgId === orgId && row.projectId === projectId,
    );
    if (idx < 0) {
      return null;
    }
    const [removed] = this.labels.splice(idx, 1);
    for (const task of this.tasks) {
      if (task.orgId === orgId && task.projectId === projectId) {
        task.labels = task.labels.filter((label) => label.id !== labelId);
      }
    }
    return removed;
  }
  async findLabelsByIds(orgId: string, projectId: string, ids: string[]) {
    return this.labels.filter(
      (row) => row.orgId === orgId && row.projectId === projectId && ids.includes(row.id),
    );
  }
}

function seedLists(repo: FakeRepo) {
  repo.lists.push(
    {
      id: LIST_TODO,
      orgId: ORG,
      projectId: PROJECT,
      name: "To do",
      position: 0,
      isDoneColumn: false,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: LIST_DONE,
      orgId: ORG,
      projectId: PROJECT,
      name: "Done",
      position: 1,
      isDoneColumn: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  );
  repo.taskLists.push({
    id: TASK_LIST_GENERAL,
    orgId: ORG,
    projectId: PROJECT,
    name: "General",
    position: 0,
    createdAt: NOW,
    updatedAt: NOW,
  });
}

function service(repo: FakeRepo, events: TaskEventPublisher = noopTaskEventPublisher) {
  return new TasksService(repo, events, { now: () => NOW });
}

const admin = { orgId: ORG, projectId: PROJECT, userId: ADMIN, role: "admin" as const };
const member = { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" as const };
const client = { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" as const };

describe("calendar dates", () => {
  it("round-trips YYYY-MM-DD without shifting the calendar day", () => {
    expect(formatCalendarDate(parseCalendarDate("2026-09-01"))).toBe("2026-09-01");
  });
});

describe("compactMove", () => {
  it("keeps dense unique ids when two sequential last-writer-wins moves apply (math only, not a lock test)", () => {
    let ids = ["a", "b", "c"];
    ids = compactMove(ids, "c", 0);
    ids = compactMove(ids, "b", 0);
    expect(ids).toEqual(["b", "c", "a"]);
    expect(new Set(ids).size).toBe(3);
  });
});

describe("TasksService lists", () => {
  it("lets admin create and reorder lists and forbids members", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const created = await svc.createStage(admin, { name: "Review" });
    expect(created.name).toBe("Review");
    await expect(svc.createStage(member, { name: "Nope" })).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
    const reordered = await svc.reorderStages(admin, {
      orderedIds: [created.id, LIST_DONE, LIST_TODO],
    });
    expect(reordered.map((row) => row.id)).toEqual([created.id, LIST_DONE, LIST_TODO]);
  });

  it("keeps only one completion column per project when marking isDoneColumn", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    expect((await svc.listStages(admin)).filter((row) => row.isDoneColumn).map((row) => row.id)).toEqual([
      LIST_DONE,
    ]);

    const created = await svc.createStage(admin, { name: "Shipped", isDoneColumn: true });
    expect(created.isDoneColumn).toBe(true);
    let stages = await svc.listStages(admin);
    expect(stages.filter((row) => row.isDoneColumn).map((row) => row.id)).toEqual([created.id]);
    expect(stages.find((row) => row.id === LIST_DONE)?.isDoneColumn).toBe(false);

    const patched = await svc.patchStage(admin, LIST_TODO, { isDoneColumn: true });
    expect(patched.isDoneColumn).toBe(true);
    stages = await svc.listStages(admin);
    expect(stages.filter((row) => row.isDoneColumn).map((row) => row.id)).toEqual([LIST_TODO]);
    expect(stages.find((row) => row.id === created.id)?.isDoneColumn).toBe(false);
    expect(stages.find((row) => row.id === LIST_DONE)?.isDoneColumn).toBe(false);
  });

  it("rejects deleting a list that still has live tasks or is the last remaining list", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    await svc.createTask(admin, { title: "Blocking", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL });
    await expect(svc.deleteStage(admin, LIST_TODO)).rejects.toMatchObject({
      code: ErrorCode.STAGE_NOT_EMPTY,
    });
    const empty = await svc.createStage(admin, { name: "Empty" });
    await expect(svc.deleteStage(admin, empty.id)).resolves.toEqual({ deleted: true });
    await svc.deleteStage(admin, LIST_DONE);
    await expect(svc.deleteStage(admin, LIST_TODO)).rejects.toMatchObject({
      code: ErrorCode.STAGE_LAST_REMAINING,
    });
  });

  it("deletes a stage that only has soft-deleted tasks by reassigning them", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const empty = await svc.createStage(admin, { name: "Ghost column" });
    const created = await svc.createTask(admin, {
      title: "Soft gone",
      stageId: empty.id,
      taskListId: TASK_LIST_GENERAL,
    });
    await svc.deleteTask(admin, created.id);
    await expect(svc.deleteStage(admin, empty.id)).resolves.toEqual({ deleted: true });
    expect(repo.tasks.find((row) => row.id === created.id)?.stageId).toBe(LIST_TODO);
  });

  it("hides lists on a project the member is not on", async () => {
    const repo = new FakeRepo();
    repo.projects.push({ id: HIDDEN_PROJECT, orgId: ORG, name: "Hidden" });
    const svc = service(repo);
    await expect(
      svc.listStages({ orgId: ORG, projectId: HIDDEN_PROJECT, userId: MEMBER, role: "member" }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NOT_FOUND });
  });
});

describe("TasksService task lists", () => {
  it("lets admin create a task list and forbids members", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const created = await svc.createTaskList(admin, { name: "Sprint 1" });
    expect(created.name).toBe("Sprint 1");
    expect(created.position).toBe(1);
    await expect(svc.createTaskList(member, { name: "Nope" })).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
  });

  it("rejects deleting a task list that still has live tasks", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    await svc.createTaskList(admin, { name: "Other" });
    await svc.createTask(admin, {
      title: "Blocking",
      stageId: LIST_TODO,
      taskListId: TASK_LIST_GENERAL,
    });
    await expect(svc.deleteTaskList(admin, TASK_LIST_GENERAL)).rejects.toMatchObject({
      code: ErrorCode.TASK_LIST_NOT_EMPTY,
    });
  });

  it("rejects deleting the last remaining task list", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    await expect(svc.deleteTaskList(admin, TASK_LIST_GENERAL)).rejects.toMatchObject({
      code: ErrorCode.TASK_LIST_LAST_REMAINING,
    });
  });
});

describe("TasksService tasks", () => {
  it("creates a task with calendar due date and assignee, and publishes events", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const events = new RecordingPublisher();
    const svc = service(repo, events);
    const created = await svc.createTask(admin, {
      title: "Ship",
      stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL,
      assigneeUserIds: [MEMBER],
      dueDate: "2026-09-20",
      priority: "high" as TaskPriority,
    });
    expect(created.dueDate).toBe("2026-09-20");
    expect(created.assigneeUserIds).toEqual([MEMBER]);
    expect(events.updated[0].change).toBe("created");
    expect(events.updated[0].orgId).toBe(ORG);
    expect(events.assigned).toHaveLength(1);
    expect(events.assigned[0].email).toBe("member-a@acme.example");
  });

  it("sanitizes HTML in description on create and patch", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const created = await svc.createTask(admin, {
      title: "Rich",
      stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL,
      description: `<p>Hi<script>alert(1)</script></p><p><a href="javascript:alert(1)">x</a></p>`,
    });
    expect(created.description).not.toContain("script");
    expect(created.description).not.toContain("javascript:");
    expect(created.description).toContain("Hi");
    const patched = await svc.patchTask(admin, created.id, {
      description: `<p style="text-align:center"><strong>Note</strong></p>`,
    });
    expect(patched.description).toContain("<strong>Note</strong>");
    expect(patched.description).toContain("text-align:center");
  });

  it("lets a client mutate their own task but not someone else's, and never delete", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const created = await svc.createTask(client, {
      title: "Client request",
      stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL,
      assigneeUserIds: [MEMBER],
    });
    expect(created.title).toBe("Client request");
    expect(created.assigneeUserIds).toEqual([MEMBER]);
    expect(created.createdByUserId).toBe(CLIENT);

    const patched = await svc.patchTask(client, created.id, { title: "Client edited", priority: "high" });
    expect(patched.title).toBe("Client edited");
    expect(patched.priority).toBe("high");
    expect(patched.createdByUserId).toBe(CLIENT);

    const moved = await svc.moveTask(client, created.id, {
      stageId: LIST_DONE,
      placement: { afterTaskId: null },
    });
    expect(moved.stageId).toBe(LIST_DONE);

    const child = await svc.createTask(client, {
      title: "Client subtask",
      stageId: LIST_DONE, taskListId: TASK_LIST_GENERAL,
      parentTaskId: created.id,
    });
    expect(child.parentTaskId).toBe(created.id);
    expect(child.createdByUserId).toBe(CLIENT);

    await expect(svc.deleteTask(client, created.id)).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
      statusCode: 403,
    });

    const others = await svc.createTask(admin, { title: "Admin task", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL });
    expect(others.createdByUserId).toBe(ADMIN);
    await expect(svc.patchTask(client, others.id, { title: "Stolen" })).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
      statusCode: 403,
    });
    await expect(
      svc.moveTask(client, others.id, { stageId: LIST_DONE, placement: { afterTaskId: null } }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
      statusCode: 403,
    });
    await expect(
      svc.createTask(client, { title: "Hijack", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL, parentTaskId: others.id }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
      statusCode: 403,
    });
    expect((await svc.getTask(client, others.id)).title).toBe("Admin task");
  });

  it("writes hybrid task history and omits description bodies and no-op same-list moves", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const created = await svc.createTask(admin, {
      title: "Alpha",
      stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL,
      description: "<p>Secret</p>",
    });
    expect(repo.audits.rows[0]?.action).toBe(AuditAction.TASK_CREATED);
    expect(repo.audits.rows[0]?.metadata).toEqual({ title: "Alpha" });

    await svc.patchTask(admin, created.id, { title: "Beta", description: "<p>Changed</p>", priority: "high" });
    const updated = repo.audits.rows.find((row) => row.action === AuditAction.TASK_UPDATED);
    expect(updated?.metadata).toEqual({
      changes: [{ field: "title", from: "Alpha", to: "Beta" }, { field: "description" }, { field: "priority", from: "none", to: "high" }],
    });
    expect(JSON.stringify(updated?.metadata)).not.toContain("Changed");
    expect(JSON.stringify(updated?.metadata)).not.toContain("<p>");

    await svc.patchTask(admin, created.id, { startDate: "2026-09-01", dueDate: "2026-09-20" });
    const dates = repo.audits.rows.filter((row) => row.action === AuditAction.TASK_UPDATED)[1];
    expect(dates?.metadata).toEqual({
      changes: [
        { field: "dueDate", from: null, to: "2026-09-20" },
        { field: "startDate", from: null, to: "2026-09-01" },
      ],
    });
    expect((await svc.getTask(admin, created.id)).startDate).toBe("2026-09-01");

    await svc.patchTask(admin, created.id, { title: "Beta" });
    expect(repo.audits.rows.filter((row) => row.action === AuditAction.TASK_UPDATED)).toHaveLength(2);

    await svc.moveTask(admin, created.id, { stageId: LIST_TODO, placement: { afterTaskId: null } });
    expect(repo.audits.rows.some((row) => row.action === AuditAction.TASK_MOVED)).toBe(false);

    await svc.moveTask(admin, created.id, { stageId: LIST_DONE, placement: { place: "end" } });
    const moved = repo.audits.rows.find((row) => row.action === AuditAction.TASK_MOVED);
    expect(moved?.metadata).toMatchObject({
      fromStageId: LIST_TODO,
      toStageId: LIST_DONE,
      toName: "Done",
    });

    const history = await svc.listTaskHistory(admin, created.id);
    expect(history[0]?.action).toBe(AuditAction.TASK_MOVED);
    expect(history.map((row) => row.action)).toEqual([
      AuditAction.TASK_MOVED,
      AuditAction.TASK_UPDATED,
      AuditAction.TASK_UPDATED,
      AuditAction.TASK_CREATED,
    ]);

    await svc.deleteTask(admin, created.id);
    expect(repo.audits.rows.at(-1)?.action).toBe(AuditAction.TASK_DELETED);
  });

  it("omits support-access rows from task history", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const created = await svc.createTask(admin, { title: "Keep", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL });
    await repo.writeAuditLog({
      orgId: ORG,
      actorUserId: ADMIN,
      action: "support_access.org_viewed",
      resourceType: "organization",
      resourceId: ORG,
      taskId: null,
    });
    const history = await svc.listTaskHistory(admin, created.id);
    expect(history).toHaveLength(1);
    expect(history[0].action).toBe(AuditAction.TASK_CREATED);
  });

  it("rejects a Globex-scoped list id", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    repo.lists.push({
      id: "00000000-0000-4000-8000-000000000099",
      orgId: OTHER_ORG,
      projectId: PROJECT,
      name: "Foreign",
      position: 0,
      isDoneColumn: false,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await expect(
      svc.createTask(admin, { title: "x", stageId: "00000000-0000-4000-8000-000000000099", taskListId: TASK_LIST_GENERAL }),
    ).rejects.toMatchObject({ code: ErrorCode.STAGE_NOT_FOUND });
  });

  it("rejects nested subtasks and allows one level", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const parent = await svc.createTask(admin, { title: "Parent", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL });
    const child = await svc.createTask(admin, {
      title: "Child",
      stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL,
      parentTaskId: parent.id,
    });
    expect(child.parentTaskId).toBe(parent.id);
    await expect(
      svc.createTask(admin, { title: "Grandchild", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL, parentTaskId: child.id }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_NESTING_NOT_ALLOWED, statusCode: 400 });
  });

  it("returns commentCount and loggedSeconds on board and getTask without leaking other-org maps", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const task = await svc.createTask(admin, { title: "Counted", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL });
    repo.commentCounts.set(task.id, 3);
    repo.loggedSeconds.set(task.id, 5400);
    // Same task id key in maps would be wrong if queried without org/project filter -
    // seed a foreign map entry that must never appear on this board.
    repo.commentCounts.set("foreign-task", 99);
    repo.loggedSeconds.set("foreign-task", 9999);

    const board = await svc.getBoard(admin);
    const card = board.lists.flatMap((list) => list.tasks).find((row) => row.id === task.id);
    expect(card?.commentCount).toBe(3);
    expect(card?.loggedSeconds).toBe(5400);
    expect(board.lists.flatMap((list) => list.tasks).every((row) => row.commentCount !== 99)).toBe(true);

    const one = await svc.getTask(admin, task.id);
    expect(one.commentCount).toBe(3);
    expect(one.loggedSeconds).toBe(5400);
  });

  it("sets labels on a task and rejects foreign label ids", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const label = await svc.createLabel(admin, { name: "Bug" });
    const task = await svc.createTask(member, {
      title: "Fix",
      stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL,
      labelIds: [label.id],
    });
    expect(task.labels.map((row) => row.name)).toEqual(["Bug"]);
    await expect(
      svc.createTask(member, {
        title: "Nope",
        stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL,
        labelIds: ["00000000-0000-4000-8000-0000000000aa"],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LABEL_NOT_FOUND });
  });

  it("lets only admin/manager create labels; members and clients are forbidden", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const created = await svc.createLabel(admin, { name: "Seed", color: "#16803c" });
    expect(created.name).toBe("Seed");
    await expect(svc.createLabel(member, { name: "Member label" })).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
    await expect(svc.createLabel(client, { name: "Client label" })).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
  });

  it("deletes a label for admin/manager and strips it from every task", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const label = await svc.createLabel(admin, { name: "Bug", color: "#dc2626" });
    const keep = await svc.createLabel(admin, { name: "Keep" });
    const first = await svc.createTask(member, {
      title: "One",
      stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL,
      labelIds: [label.id, keep.id],
    });
    const second = await svc.createTask(member, {
      title: "Two",
      stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL,
      labelIds: [label.id],
    });
    await expect(svc.deleteLabel(member, label.id)).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
    await expect(svc.deleteLabel(client, label.id)).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });

    const deleted = await svc.deleteLabel(admin, label.id);
    expect(deleted.id).toBe(label.id);
    expect(deleted.removedFromTaskCount).toBe(2);

    const board = await svc.getBoard(admin);
    expect(board.labels.map((row) => row.id)).toEqual([keep.id]);
    const cards = board.lists.flatMap((list) => list.tasks).filter((row) => row.id === first.id || row.id === second.id);
    expect(cards).toHaveLength(2);
    expect(cards.every((row) => row.labels.every((item) => item.id !== label.id))).toBe(true);
    expect(cards.find((row) => row.id === first.id)?.labels.map((item) => item.id)).toEqual([keep.id]);

    await expect(svc.deleteLabel(admin, label.id)).rejects.toMatchObject({
      code: ErrorCode.LABEL_NOT_FOUND,
    });
  });

  it("lets a client assign labels on their own task but not on someone else's", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const svc = service(repo);
    const label = await svc.createLabel(admin, { name: "Urgent", color: "#dc2626" });
    const own = await svc.createTask(client, { title: "Mine", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL });
    const others = await svc.createTask(admin, { title: "Theirs", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL });
    const patched = await svc.patchTask(client, own.id, { labelIds: [label.id] });
    expect(patched.labels.map((row) => row.id)).toEqual([label.id]);
    await expect(svc.patchTask(client, others.id, { labelIds: [label.id] })).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
  });

  it("moves a task onto the done column and sets completedAt", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    const events = new RecordingPublisher();
    const svc = service(repo, events);
    const task = await svc.createTask(admin, { title: "Do", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL });
    const moved = await svc.moveTask(admin, task.id, { stageId: LIST_DONE, placement: { place: "end" } });
    expect(moved.stageId).toBe(LIST_DONE);
    expect(moved.completedAt).toBe(NOW.toISOString());
    expect(moved.position).toBe(0);
    expect(events.updated.some((row) => row.change === "moved")).toBe(true);
  });

  it("rejects assigning a user who is not on the project", async () => {
    const repo = new FakeRepo();
    seedLists(repo);
    repo.orgMembers.push({ userId: OUTSIDER, role: "member" });
    const svc = service(repo);
    await expect(
      svc.createTask(admin, { title: "x", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL, assigneeUserIds: [OUTSIDER] }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_ASSIGNEE_NOT_ALLOWED });
  });

  describe("listTasks pagination", () => {
    it("returns page meta and only the requested page of tasks", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      for (let i = 0; i < 75; i += 1) {
        await svc.createTask(admin, {
          title: `T${String(i).padStart(3, "0")}`,
          stageId: LIST_TODO,
          taskListId: TASK_LIST_GENERAL,
        });
      }
      const page0 = await svc.listTasks(admin, {
        limit: 50,
        offset: 0,
        sort: "title",
        sortDir: "asc",
      });
      expect(page0.page).toEqual({ limit: 50, offset: 0, total: 75 });
      expect(page0.tasks).toHaveLength(50);
      expect(page0.stages.map((row) => row.id)).toEqual(
        expect.arrayContaining([LIST_TODO, LIST_DONE]),
      );

      const page1 = await svc.listTasks(admin, {
        limit: 50,
        offset: 50,
        sort: "title",
        sortDir: "asc",
      });
      expect(page1.page).toEqual({ limit: 50, offset: 50, total: 75 });
      expect(page1.tasks).toHaveLength(25);
      const ids0 = new Set(page0.tasks.map((row) => row.id));
      expect(page1.tasks.every((row) => !ids0.has(row.id))).toBe(true);
    });

    it("out-of-range offset returns empty tasks with correct total", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      await svc.createTask(admin, { title: "Only", stageId: LIST_TODO, taskListId: TASK_LIST_GENERAL });
      const page = await svc.listTasks(admin, {
        limit: 50,
        offset: 100,
        sort: "position",
        sortDir: "asc",
      });
      expect(page.tasks).toEqual([]);
      expect(page.page).toEqual({ limit: 50, offset: 100, total: 1 });
    });

    it("filters by priority and resets total to the filtered set", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      await svc.createTask(admin, {
        title: "High",
        stageId: LIST_TODO,
        taskListId: TASK_LIST_GENERAL,
        priority: "high",
      });
      await svc.createTask(admin, {
        title: "Low",
        stageId: LIST_TODO,
        taskListId: TASK_LIST_GENERAL,
        priority: "low",
      });
      const page = await svc.listTasks(admin, {
        limit: 50,
        offset: 0,
        priority: "high",
        sort: "position",
        sortDir: "asc",
      });
      expect(page.page.total).toBe(1);
      expect(page.tasks.map((row) => row.title)).toEqual(["High"]);
    });

    it("filters overdue excluding done-column and completed tasks", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      const overdue = await svc.createTask(admin, {
        title: "Late",
        stageId: LIST_TODO,
        taskListId: TASK_LIST_GENERAL,
        dueDate: "2026-01-01",
      });
      await svc.createTask(admin, {
        title: "Done late",
        stageId: LIST_DONE,
        taskListId: TASK_LIST_GENERAL,
        dueDate: "2026-01-01",
      });
      await svc.createTask(admin, {
        title: "Future",
        stageId: LIST_TODO,
        taskListId: TASK_LIST_GENERAL,
        dueDate: "2026-12-31",
      });
      void overdue;
      const page = await svc.listTasks(admin, {
        limit: 50,
        offset: 0,
        due: "overdue",
        today: "2026-06-01",
        sort: "position",
        sortDir: "asc",
      });
      expect(page.tasks.map((row) => row.title)).toEqual(["Late"]);
      expect(page.page.total).toBe(1);
    });

    it("aggregates comments/time only for the returned page ids", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      const first = await svc.createTask(admin, {
        title: "A",
        stageId: LIST_TODO,
        taskListId: TASK_LIST_GENERAL,
      });
      const second = await svc.createTask(admin, {
        title: "B",
        stageId: LIST_TODO,
        taskListId: TASK_LIST_GENERAL,
      });
      repo.commentCounts.set(first.id, 7);
      repo.commentCounts.set(second.id, 99);
      repo.loggedSeconds.set(first.id, 120);
      repo.loggedSeconds.set(second.id, 999);
      const page = await svc.listTasks(admin, {
        limit: 1,
        offset: 0,
        sort: "title",
        sortDir: "asc",
      });
      expect(page.tasks).toHaveLength(1);
      expect(page.tasks[0]?.id).toBe(first.id);
      expect(page.tasks[0]?.commentCount).toBe(7);
      expect(page.tasks[0]?.loggedSeconds).toBe(120);
    });
  });

  describe("board prefix + anchor move contract", () => {
    async function seedColumn(svc: ReturnType<typeof service>, count: number, stageId = LIST_TODO) {
      const created = [];
      for (let i = 0; i < count; i += 1) {
        created.push(
          await svc.createTask(admin, {
            title: `C${String(i).padStart(2, "0")}`,
            stageId,
            taskListId: TASK_LIST_GENERAL,
          }),
        );
      }
      return created;
    }

    it("returns per-column prefix with true taskCount/hasMore/nextOffset", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      await seedColumn(svc, 12);
      const board = await svc.getBoard(admin, { limitPerColumn: 5 });
      const todo = board.lists.find((list) => list.id === LIST_TODO);
      expect(todo?.tasks).toHaveLength(5);
      expect(todo?.taskCount).toBe(12);
      expect(todo?.hasMore).toBe(true);
      expect(todo?.nextOffset).toBe(5);
      expect(todo?.taskCount).not.toBe(todo?.tasks.length);

      const page = await svc.listBoardColumnTasks(admin, {
        stageId: LIST_TODO,
        limit: 5,
        offset: 5,
      });
      expect(page.tasks).toHaveLength(5);
      expect(page.taskCount).toBe(12);
      expect(page.hasMore).toBe(true);
      expect(page.nextOffset).toBe(10);
      expect(page.tasks.every((row) => !todo!.tasks.some((loaded) => loaded.id === row.id))).toBe(true);
    });

    it("reorder within a loaded prefix via afterTaskId lands at the absolute position", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      const created = await seedColumn(svc, 8);
      const board = await svc.getBoard(admin, { limitPerColumn: 3 });
      const loaded = board.lists.find((list) => list.id === LIST_TODO)!.tasks;
      expect(loaded.map((row) => row.id)).toEqual(created.slice(0, 3).map((row) => row.id));

      // Move the third loaded card after the first loaded neighbor.
      const moved = await svc.moveTask(admin, loaded[2]!.id, {
        stageId: LIST_TODO,
        placement: { afterTaskId: loaded[0]!.id },
      });
      expect(moved.position).toBe(1);

      const full = await svc.listBoardColumnTasks(admin, {
        stageId: LIST_TODO,
        limit: 100,
        offset: 0,
      });
      expect(full.tasks.map((row) => row.id)).toEqual([
        created[0]!.id,
        created[2]!.id,
        created[1]!.id,
        created[3]!.id,
        created[4]!.id,
        created[5]!.id,
        created[6]!.id,
        created[7]!.id,
      ]);
    });

    it('place:"end" on a column with hasMore=true lands at the TRUE end of the full column', async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      const created = await seedColumn(svc, 10);
      const board = await svc.getBoard(admin, { limitPerColumn: 3 });
      const todo = board.lists.find((list) => list.id === LIST_TODO)!;
      expect(todo.hasMore).toBe(true);
      expect(todo.tasks).toHaveLength(3);

      // Client only "sees" the loaded window; place:end must still go past unloaded rows.
      const moved = await svc.moveTask(admin, todo.tasks[0]!.id, {
        stageId: LIST_TODO,
        placement: { place: "end" },
      });
      expect(moved.position).toBe(9);

      const full = await svc.listBoardColumnTasks(admin, {
        stageId: LIST_TODO,
        limit: 100,
        offset: 0,
      });
      expect(full.tasks.at(-1)?.id).toBe(created[0]!.id);
      expect(full.tasks.map((row) => row.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    it("load-more append while a move is in flight does not corrupt compact positions", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      const created = await seedColumn(svc, 10);
      const board = await svc.getBoard(admin, { limitPerColumn: 3 });
      const todo = board.lists.find((list) => list.id === LIST_TODO)!;

      // Simulate FE: drag starts against prefix anchors, load-more races in parallel.
      const [moved, more] = await Promise.all([
        svc.moveTask(admin, todo.tasks[0]!.id, {
          stageId: LIST_TODO,
          placement: { afterTaskId: todo.tasks[1]!.id },
        }),
        svc.listBoardColumnTasks(admin, {
          stageId: LIST_TODO,
          limit: 3,
          offset: todo.nextOffset,
        }),
      ]);

      expect(moved.position).toBe(1);
      expect(more.taskCount).toBe(10);
      expect(more.tasks.length).toBeGreaterThan(0);

      const full = await svc.listBoardColumnTasks(admin, {
        stageId: LIST_TODO,
        limit: 100,
        offset: 0,
      });
      expect(full.tasks.map((row) => row.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(new Set(full.tasks.map((row) => row.id)).size).toBe(10);
      expect(full.tasks.map((row) => row.id).sort()).toEqual(created.map((row) => row.id).sort());
    });

    it("cross-column move works when only a subset is loaded on source and destination", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      const todos = await seedColumn(svc, 8, LIST_TODO);
      const dones = await seedColumn(svc, 6, LIST_DONE);

      const board = await svc.getBoard(admin, { limitPerColumn: 2 });
      const todoCol = board.lists.find((list) => list.id === LIST_TODO)!;
      const doneCol = board.lists.find((list) => list.id === LIST_DONE)!;
      expect(todoCol.tasks).toHaveLength(2);
      expect(todoCol.taskCount).toBe(8);
      expect(doneCol.tasks).toHaveLength(2);
      expect(doneCol.taskCount).toBe(6);

      const moving = todoCol.tasks[0]!;
      const destAnchor = doneCol.tasks[0]!;
      const moved = await svc.moveTask(admin, moving.id, {
        stageId: LIST_DONE,
        placement: { afterTaskId: destAnchor.id },
      });
      expect(moved.stageId).toBe(LIST_DONE);
      expect(moved.position).toBe(1);

      const after = await svc.getBoard(admin, { limitPerColumn: 100 });
      const todoAfter = after.lists.find((list) => list.id === LIST_TODO)!;
      const doneAfter = after.lists.find((list) => list.id === LIST_DONE)!;
      expect(todoAfter.taskCount).toBe(7);
      expect(doneAfter.taskCount).toBe(7);
      expect(todoAfter.tasks.map((row) => row.id)).not.toContain(moving.id);
      expect(doneAfter.tasks.map((row) => row.id)).toEqual([
        dones[0]!.id,
        todos[0]!.id,
        dones[1]!.id,
        dones[2]!.id,
        dones[3]!.id,
        dones[4]!.id,
        dones[5]!.id,
      ]);
    });

    it("rejects an afterTaskId that is not in the destination column sibling set", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      const [todoTask] = await seedColumn(svc, 1, LIST_TODO);
      const [doneTask] = await seedColumn(svc, 1, LIST_DONE);
      await expect(
        svc.moveTask(admin, todoTask!.id, {
          stageId: LIST_TODO,
          placement: { afterTaskId: doneTask!.id },
        }),
      ).rejects.toMatchObject({ code: ErrorCode.TASK_MOVE_ANCHOR_INVALID, statusCode: 400 });
    });

    it("taskCount stays correct after add, move in, move out, and delete", async () => {
      const repo = new FakeRepo();
      seedLists(repo);
      const svc = service(repo);
      const todos = await seedColumn(svc, 4, LIST_TODO);
      await seedColumn(svc, 2, LIST_DONE);

      let board = await svc.getBoard(admin, { limitPerColumn: 2 });
      expect(board.lists.find((list) => list.id === LIST_TODO)?.taskCount).toBe(4);
      expect(board.lists.find((list) => list.id === LIST_DONE)?.taskCount).toBe(2);
      // Header must never report the loaded-window length as the total.
      expect(board.lists.find((list) => list.id === LIST_TODO)?.tasks.length).toBe(2);

      const added = await svc.createTask(admin, {
        title: "New",
        stageId: LIST_TODO,
        taskListId: TASK_LIST_GENERAL,
      });
      board = await svc.getBoard(admin, { limitPerColumn: 2 });
      expect(board.lists.find((list) => list.id === LIST_TODO)?.taskCount).toBe(5);

      // Move into Done (out of Todo).
      await svc.moveTask(admin, added.id, { stageId: LIST_DONE, placement: { place: "end" } });
      board = await svc.getBoard(admin, { limitPerColumn: 2 });
      expect(board.lists.find((list) => list.id === LIST_TODO)?.taskCount).toBe(4);
      expect(board.lists.find((list) => list.id === LIST_DONE)?.taskCount).toBe(3);

      // Move back out of Done into Todo.
      await svc.moveTask(admin, added.id, { stageId: LIST_TODO, placement: { place: "end" } });
      board = await svc.getBoard(admin, { limitPerColumn: 2 });
      expect(board.lists.find((list) => list.id === LIST_TODO)?.taskCount).toBe(5);
      expect(board.lists.find((list) => list.id === LIST_DONE)?.taskCount).toBe(2);

      await svc.deleteTask(admin, todos[0]!.id);
      board = await svc.getBoard(admin, { limitPerColumn: 2 });
      expect(board.lists.find((list) => list.id === LIST_TODO)?.taskCount).toBe(4);
      expect(board.lists.find((list) => list.id === LIST_DONE)?.taskCount).toBe(2);
      expect(board.lists.find((list) => list.id === LIST_TODO)?.taskCount).not.toBe(
        board.lists.find((list) => list.id === LIST_TODO)?.tasks.length,
      );
    });
  });
});
