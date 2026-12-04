import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole } from "@prisma/client";
import { AppError, ErrorCode } from "../../errors.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import { noopTaskEventPublisher } from "./tasks.events.js";
import { registerTaskRoutes } from "./tasks.routes.js";
import { TasksService } from "./tasks.service.js";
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
import { compactMove, resolveMoveIndex, MoveAnchorError } from "./tasks.order.js";
import { createMemoryAudits, type AuditWriteInput } from "../../lib/audit.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const ADMIN_A = "00000000-0000-4000-8000-000000000002";
const MEMBER_A = "00000000-0000-4000-8000-000000000003";
const ADMIN_B = "00000000-0000-4000-8000-000000000004";
const CLIENT_A = "00000000-0000-4000-8000-000000000006";
const PROJECT_A1 = "00000000-0000-4000-8000-000000000021";
const PROJECT_A2 = "00000000-0000-4000-8000-000000000023";
const PROJECT_B = "00000000-0000-4000-8000-000000000022";
const LIST_A = "00000000-0000-4000-8000-000000000031";
const LIST_A_DONE = "00000000-0000-4000-8000-000000000032";
const LIST_B = "00000000-0000-4000-8000-000000000033";
const TASK_LIST_A = "00000000-0000-4000-8000-000000000051";
const TASK_LIST_B = "00000000-0000-4000-8000-000000000052";
const TASK_A = "00000000-0000-4000-8000-000000000041";
const TASK_B = "00000000-0000-4000-8000-000000000042";
const NOW = new Date("2026-09-14T12:00:00.000Z");

class Store implements AuthRepository, OrgRepository, TasksRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  projects: ProjectRef[] = [];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [];
  lists: StageRecord[] = [];
  taskLists: TaskListRecord[] = [];
  tasks: TaskRecord[] = [];
  labels: LabelRecord[] = [];
  seq = 80;
  audits = createMemoryAudits();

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
    const all = this.members.filter((row: { orgId: string }) => row.orgId === orgId);
    void query.q;
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listMembersForExport(orgId: string, _q: string, max: number) {
    return this.members.filter((row: { orgId: string }) => row.orgId === orgId).slice(0, max);
  }
  async findMember(orgId: string, userId: string) {
    const row = this.members.find((member) => member.orgId === orgId && member.userId === userId);
    return row
      ? { orgId: row.orgId, userId: row.userId, role: row.role, disabledAt: row.disabledAt }
      : null;
  }
  async countActiveAdmins(orgId: string) {
    return this.members.filter(
      (member) => member.orgId === orgId && member.role === "admin" && member.disabledAt === null,
    ).length;
  }
  async setMemberDisabledAt(orgId: string, userId: string, disabledAt: Date | null) {
    const row = this.members.find((member) => member.orgId === orgId && member.userId === userId);
    if (!row) throw new Error("member not found");
    row.disabledAt = disabledAt;
    return { orgId: row.orgId, userId: row.userId, role: row.role, disabledAt: row.disabledAt };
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
  async writeAuditLog(input: AuditWriteInput) {
    await this.audits.write(input);
  }
  async listTaskHistory(orgId: string, taskId: string) {
    return this.audits.listTask(orgId, taskId);
  }
  async acceptInvite(): Promise<never> {
    throw new Error("unused");
  }

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
    const row = this.projectMembers.find(
      (member) => member.orgId === orgId && member.projectId === projectId && member.userId === userId,
    );
    return row ? { userId: row.userId, role: row.role } : null;
  }
  async findOrgMember(orgId: string, userId: string): Promise<MemberRef | null> {
    const row = this.members.find((member) => member.orgId === orgId && member.userId === userId);
    return row ? { userId: row.userId, role: row.role } : null;
  }
  async findUserEmail(userId: string) {
    return this.users.find((user) => user.id === userId)?.email ?? null;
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
    if (input.isDoneColumn) {
      for (const list of this.lists) {
        if (list.orgId === input.orgId && list.projectId === input.projectId) {
          list.isDoneColumn = false;
        }
      }
    }
    const row: StageRecord = {
      id: `00000000-0000-4000-8000-0000000000${this.seq++}`,
      orgId: input.orgId,
      projectId: input.projectId,
      name: input.name,
      isDoneColumn: input.isDoneColumn,
      position: this.lists.filter((list) => list.projectId === input.projectId).length,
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
      const row = this.lists.find((list) => list.id === id && list.projectId === projectId);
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
    const row: TaskListRecord = {
      id: `00000000-0000-4000-8000-0000000000${this.seq++}`,
      orgId: input.orgId,
      projectId: input.projectId,
      name: input.name,
      position: this.taskLists.filter((list) => list.projectId === input.projectId).length,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.taskLists.push(row);
    return row;
  }
  async updateTaskList(input: {
    orgId: string;
    projectId: string;
    taskListId: string;
    name?: string;
  }) {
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
      const row = this.taskLists.find((list) => list.id === id && list.projectId === projectId);
      if (row) {
        row.position = position;
      }
    });
    return this.listTaskLists(orgId, projectId);
  }
  async listTasks(orgId: string, projectId: string, filterTaskListId?: string | null) {
    return this.tasks.filter(
      (row) =>
        row.orgId === orgId &&
        row.projectId === projectId &&
        !row.deletedAt &&
        (!filterTaskListId || row.taskListId === filterTaskListId),
    );
  }
  async listTasksPage(orgId: string, projectId: string, query: ListTasksPageQuery) {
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
    all.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listBoardColumnTasks(orgId: string, projectId: string, query: BoardColumnPageQuery) {
    let all = this.tasks.filter(
      (row) =>
        row.orgId === orgId &&
        row.projectId === projectId &&
        row.stageId === query.stageId &&
        !row.deletedAt &&
        (!query.taskListId || row.taskListId === query.taskListId),
    );
    all.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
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
    const row: TaskRecord = {
      id: `00000000-0000-4000-8000-0000000000${this.seq++}`,
      orgId: input.orgId,
      projectId: input.projectId,
      stageId: input.stageId,
      taskListId: input.taskListId,
      parentTaskId: input.parentTaskId,
      number: this.tasks.length + 1,
      title: input.title,
      description: input.description,
      priority: input.priority,
      position: this.tasks.filter(
        (task) =>
          task.taskListId === input.taskListId &&
          task.stageId === input.stageId &&
          !task.deletedAt,
      ).length,
      assigneeUserIds: input.assigneeUserIds,
      createdByUserId: input.createdByUserId,
      dueDate: input.dueDate,
      startDate: null,
      endDate: null,
      completedAt: input.completedAt,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
      labels: [],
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
    if (input.taskListId !== undefined) {
      row.taskListId = input.taskListId;
    }
    if (input.startDate !== undefined) {
      row.startDate = input.startDate;
    }
    if (input.assigneeUserIds !== undefined) {
      row.assigneeUserIds = input.assigneeUserIds;
    }
    if (input.labelIds !== undefined) {
      row.labels = this.labels.filter(
        (label) =>
          label.orgId === input.orgId &&
          label.projectId === input.projectId &&
          input.labelIds!.includes(label.id),
      );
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
      .filter((row) => row.taskListId === task.taskListId && row.stageId === dest.id && !row.deletedAt)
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
    destIds.forEach((id, position) => {
      const row = this.tasks.find((item) => item.id === id);
      if (row) {
        row.position = position;
        row.stageId = dest.id;
      }
    });
    task.stageId = dest.id;
    task.completedAt = dest.isDoneColumn ? input.now : null;
    if (input.audit) {
      await this.audits.write(input.audit);
    }
    return task;
  }
  async listLabels(orgId: string, projectId: string) {
    return this.labels.filter((row) => row.orgId === orgId && row.projectId === projectId);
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
  async createLabel(input: { orgId: string; projectId: string; name: string; color: string }) {
    const row: LabelRecord = { id: `00000000-0000-4000-8000-0000000000${this.seq++}`, ...input };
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

async function createHarness() {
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
    { id: PROJECT_A1, orgId: ORG_A, name: "Acme Project" },
    { id: PROJECT_A2, orgId: ORG_A, name: "Acme Other" },
    { id: PROJECT_B, orgId: ORG_B, name: "Globex Project" },
  );
  store.projectMembers.push(
    { orgId: ORG_A, projectId: PROJECT_A1, userId: ADMIN_A, role: "admin" },
    { orgId: ORG_A, projectId: PROJECT_A1, userId: MEMBER_A, role: "member" },
    { orgId: ORG_A, projectId: PROJECT_A1, userId: CLIENT_A, role: "client" },
    { orgId: ORG_B, projectId: PROJECT_B, userId: ADMIN_B, role: "admin" },
  );
  const list = (id: string, orgId: string, projectId: string, name: string, position: number, done = false): StageRecord => ({
    id,
    orgId,
    projectId,
    name,
    position,
    isDoneColumn: done,
    createdAt: NOW,
    updatedAt: NOW,
  });
  store.lists.push(
    list(LIST_A, ORG_A, PROJECT_A1, "To do", 0),
    list(LIST_A_DONE, ORG_A, PROJECT_A1, "Done", 1, true),
    list(LIST_B, ORG_B, PROJECT_B, "To do", 0),
  );
  store.taskLists.push(
    {
      id: TASK_LIST_A,
      orgId: ORG_A,
      projectId: PROJECT_A1,
      name: "General",
      position: 0,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: TASK_LIST_B,
      orgId: ORG_B,
      projectId: PROJECT_B,
      name: "General",
      position: 0,
      createdAt: NOW,
      updatedAt: NOW,
    },
  );
  const task = (
    id: string,
    orgId: string,
    projectId: string,
    listId: string,
    taskListId: string,
    title: string,
  ): TaskRecord => ({
    id,
    orgId,
    projectId,
    stageId: listId,
    taskListId,
    parentTaskId: null,
    number: 1,
    title,
    description: "",
    priority: "none",
    position: 0,
    assigneeUserIds: [],
    createdByUserId: null,
    dueDate: null,
    startDate: null,
    endDate: null,
    completedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    labels: [],
  });
  store.tasks.push(task(TASK_A, ORG_A, PROJECT_A1, LIST_A, TASK_LIST_A, "Acme task"), task(TASK_B, ORG_B, PROJECT_B, LIST_B, TASK_LIST_B, "Globex task"));

  const jwt = createJwtSigner("tasks-isolation-secret", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerTaskRoutes(app, new TasksService(store, noopTaskEventPublisher, { now: () => NOW }), guards);
  const token = async (user: AuthUserRecord) =>
    jwt.signAccessToken({
      sub: user.id,
      orgId: user.orgs[0].orgId,
      isPlatformSuperAdmin: false,
    });
  return {
    app,
    store,
    tokenA: await token(adminA),
    tokenMember: await token(memberA),
    tokenClient: await token(clientA),
    tokenB: await token(adminB),
  };
}

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || !("error" in body)) {
    return undefined;
  }
  return (body as { error?: { code?: string } }).error?.code;
}

describe("task tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  it("returns 404 when Org A guesses Org B's task id", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${TASK_B}`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
    expect(JSON.stringify(res.json())).not.toContain("Globex");
  });

  it("returns 404 or empty when Org A fetches a Globex task-list under Acme context", async () => {
    harness = await createHarness();
    const foreignProject = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_B}/stages`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(foreignProject.statusCode).toBe(404);
    expect(errorCode(foreignProject.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
    expect(JSON.stringify(foreignProject.json())).not.toContain("Globex");

    const acmeLists = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/stages`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(acmeLists.statusCode).toBe(200);
    const listIds = (acmeLists.json() as { data: { stages: { id: string }[] } }).data.stages.map(
      (row) => row.id,
    );
    expect(listIds).not.toContain(LIST_B);
    expect(JSON.stringify(acmeLists.json())).not.toContain("Globex");

    const stolenList = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/stages/${LIST_B}`,
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_A,
        "content-type": "application/json",
      },
      payload: { name: "Stolen" },
    });
    expect(stolenList.statusCode).toBe(404);
    expect(errorCode(stolenList.json())).toBe(ErrorCode.STAGE_NOT_FOUND);
    expect(JSON.stringify(stolenList.json())).not.toContain("Globex");
  });

  it("rejects Org A admin using Org B path/header for GET board and PATCH list", async () => {
    harness = await createHarness();
    const board = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}/board`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_B },
    });
    expect(board.statusCode).toBe(403);
    expect([ErrorCode.ORG_ACCESS_DENIED, ErrorCode.ORG_ID_MISMATCH]).toContain(errorCode(board.json()));
    expect(JSON.stringify(board.json())).not.toContain("Globex");

    const patch = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}/stages/${LIST_B}`,
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_B,
        "content-type": "application/json",
      },
      payload: { name: "Stolen" },
    });
    expect(patch.statusCode).toBe(403);
    expect([ErrorCode.ORG_ACCESS_DENIED, ErrorCode.ORG_ID_MISMATCH]).toContain(errorCode(patch.json()));
    expect(JSON.stringify(patch.json())).not.toContain("Globex");
  });

  it("scopes board commentCount and loggedSeconds to the request org/project", async () => {
    harness = await createHarness();
    harness.store.commentCounts.set(TASK_A, 2);
    harness.store.loggedSeconds.set(TASK_A, 120);
    harness.store.commentCounts.set(TASK_B, 50);
    harness.store.loggedSeconds.set(TASK_B, 9999);

    const board = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/board`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(board.statusCode).toBe(200);
    const body = board.json() as {
      data: { lists: { tasks: { id: string; commentCount: number; loggedSeconds: number }[] }[] };
    };
    const tasks = body.data.lists.flatMap((list) => list.tasks);
    const acme = tasks.find((row) => row.id === TASK_A);
    expect(acme?.commentCount).toBe(2);
    expect(acme?.loggedSeconds).toBe(120);
    expect(tasks.some((row) => row.id === TASK_B)).toBe(false);
    expect(JSON.stringify(body)).not.toContain("Globex");
  });

  it("returns 404 when Org A patches Org B's task id under Acme context", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${TASK_B}`,
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_A,
        "content-type": "application/json",
      },
      payload: { title: "Stolen" },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
    expect(JSON.stringify(res.json())).not.toContain("Globex");
  });

  it("hides an unassigned project from an org member", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A2}/tasks`,
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
  });

  it("forbids member list writes; lets a client mutate own tasks but not others' or delete", async () => {
    harness = await createHarness();
    const list = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/stages`,
      headers: { authorization: `Bearer ${harness.tokenMember}`, "content-type": "application/json" },
      payload: { name: "Blocked" },
    });
    expect(list.statusCode).toBe(403);
    expect(errorCode(list.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { title: "Client request", stageId: LIST_A, taskListId: TASK_LIST_A, assigneeUserIds: [MEMBER_A] },
    });
    expect(created.statusCode).toBe(201);
    const task = (
      created.json() as { data: { id: string; assigneeUserIds: string[]; createdByUserId: string | null } }
    ).data;
    expect(task.assigneeUserIds).toEqual([MEMBER_A]);
    expect(task.createdByUserId).toBe(CLIENT_A);

    const patched = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${task.id}`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { title: "Client edited" },
    });
    expect(patched.statusCode).toBe(200);
    expect((patched.json() as { data: { title: string; createdByUserId: string | null } }).data.title).toBe(
      "Client edited",
    );
    expect((patched.json() as { data: { createdByUserId: string | null } }).data.createdByUserId).toBe(CLIENT_A);

    const spoof = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${task.id}`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { title: "Still mine", createdByUserId: MEMBER_A },
    });
    expect(spoof.statusCode).toBe(400);
    expect(errorCode(spoof.json())).toBe(ErrorCode.VALIDATION_ERROR);

    const moved = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${task.id}/move`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { stageId: LIST_A_DONE, place: "end" },
    });
    expect(moved.statusCode).toBe(200);
    expect((moved.json() as { data: { stageId: string } }).data.stageId).toBe(LIST_A_DONE);

    const child = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { title: "Own subtask", stageId: LIST_A_DONE, taskListId: TASK_LIST_A, parentTaskId: task.id },
    });
    expect(child.statusCode).toBe(201);

    const deleted = await harness.app.inject({
      method: "DELETE",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${task.id}`,
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(deleted.statusCode).toBe(403);
    expect(errorCode(deleted.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const foreignPatch = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${TASK_A}`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { title: "Stolen" },
    });
    expect(foreignPatch.statusCode).toBe(403);
    expect(errorCode(foreignPatch.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const foreignMove = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${TASK_A}/move`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { stageId: LIST_A_DONE, place: "end" },
    });
    expect(foreignMove.statusCode).toBe(403);
    expect(errorCode(foreignMove.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const foreignChild = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { title: "Hijack", stageId: LIST_A, taskListId: TASK_LIST_A, parentTaskId: TASK_A },
    });
    expect(foreignChild.statusCode).toBe(403);
    expect(errorCode(foreignChild.json())).toBe(ErrorCode.AUTH_FORBIDDEN);
  });

  it("rejects assigning a Globex user onto an Acme task", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks`,
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_A,
        "content-type": "application/json",
      },
      payload: { title: "Assigned out", stageId: LIST_A, taskListId: TASK_LIST_A, assigneeUserIds: [ADMIN_B] },
    });
    expect(res.statusCode).toBe(403);
    expect(errorCode(res.json())).toBe(ErrorCode.USER_NOT_ORG_MEMBER);
    expect(JSON.stringify(res.json())).not.toContain("Globex");
  });

  it("accepts multiple Acme assignees and rejects Globex on PATCH", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks`,
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_A,
        "content-type": "application/json",
      },
      payload: {
        title: "Pair work",
        stageId: LIST_A, taskListId: TASK_LIST_A,
        assigneeUserIds: [MEMBER_A, ADMIN_A],
      },
    });
    expect(created.statusCode).toBe(201);
    const data = created.json() as { data: { id: string; assigneeUserIds: string[] } };
    expect(data.data.assigneeUserIds).toEqual(expect.arrayContaining([MEMBER_A, ADMIN_A]));
    expect(data.data.assigneeUserIds).toHaveLength(2);

    const board = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/board`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(board.statusCode).toBe(200);
    expect(JSON.stringify(board.json())).not.toContain(ADMIN_B);

    const patched = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${data.data.id}`,
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_A,
        "content-type": "application/json",
      },
      payload: { assigneeUserIds: [MEMBER_A, ADMIN_B] },
    });
    expect(patched.statusCode).toBe(403);
    expect(errorCode(patched.json())).toBe(ErrorCode.USER_NOT_ORG_MEMBER);
  });

  it("lets a member create a task and an admin move it to done", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks`,
      headers: { authorization: `Bearer ${harness.tokenMember}`, "content-type": "application/json" },
      payload: { title: "New", stageId: LIST_A, taskListId: TASK_LIST_A, dueDate: "2026-09-21" },
    });
    expect(created.statusCode).toBe(201);
    const taskId = (created.json() as { data: { id: string; dueDate: string } }).data.id;
    expect((created.json() as { data: { dueDate: string } }).data.dueDate).toBe("2026-09-21");

    const moved = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${taskId}/move`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "content-type": "application/json" },
      payload: { stageId: LIST_A_DONE, place: "end" },
    });
    expect(moved.statusCode).toBe(200);
    expect((moved.json() as { data: { stageId: string; completedAt: string | null } }).data.stageId).toBe(
      LIST_A_DONE,
    );
    expect((moved.json() as { data: { completedAt: string | null } }).data.completedAt).toBe(NOW.toISOString());
  });

  it("lets a client read task history and hides Globex rows and support-access", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { title: "Client history", stageId: LIST_A, taskListId: TASK_LIST_A, description: "<p>Private</p>" },
    });
    expect(created.statusCode).toBe(201);
    const taskId = (created.json() as { data: { id: string } }).data.id;

    await harness.store.writeAuditLog({
      orgId: ORG_A,
      actorUserId: ADMIN_A,
      action: "support_access.org_viewed",
      resourceType: "organization",
      resourceId: ORG_A,
      taskId: null,
    });
    await harness.store.writeAuditLog({
      orgId: ORG_B,
      actorUserId: ADMIN_B,
      action: "task.created",
      resourceType: "task",
      resourceId: taskId,
      taskId,
      metadata: { title: "Globex leak" },
    });

    const history = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${taskId}/history`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "x-org-id": ORG_A },
    });
    expect(history.statusCode).toBe(200);
    const rows = (history.json() as { data: { history: { action: string; metadata: Record<string, unknown> }[] } })
      .data.history;
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("task.created");
    expect(JSON.stringify(rows)).not.toContain("Private");
    expect(JSON.stringify(rows)).not.toContain("Globex");
    expect(JSON.stringify(rows)).not.toContain("support_access");
  });

  it("returns 404 when Globex guesses an Acme task history id", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}/tasks/${TASK_A}/history`,
      headers: { authorization: `Bearer ${harness.tokenB}`, "x-org-id": ORG_B },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
    expect(JSON.stringify(res.json())).not.toContain("Acme");
  });

  it("returns 404 when a member reads history on a project they are not on", async () => {
    harness = await createHarness();
    harness.store.tasks.push({
      id: "00000000-0000-4000-8000-000000000049",
      orgId: ORG_A,
      projectId: PROJECT_A2,
      stageId: LIST_A, taskListId: TASK_LIST_A,
      parentTaskId: null,
      number: 9,
      title: "Hidden",
      description: "",
      priority: "none",
      position: 0,
      assigneeUserIds: [],
      createdByUserId: null,
      dueDate: null,
      startDate: null,
      endDate: null,
      completedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
      labels: [],
    });
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A2}/tasks/00000000-0000-4000-8000-000000000049/history`,
      headers: { authorization: `Bearer ${harness.tokenMember}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
  });

  it("keeps labels project-scoped: Globex cannot list/create/use Acme labels", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "content-type": "application/json" },
      payload: { name: "Acme-only", color: "#185ae8" },
    });
    expect(created.statusCode).toBe(201);
    const labelId = (created.json() as { data: { id: string } }).data.id;

    const listA = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(listA.statusCode).toBe(200);
    expect(JSON.stringify(listA.json())).toContain("Acme-only");

    const listB = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}/labels`,
      headers: { authorization: `Bearer ${harness.tokenB}`, "x-org-id": ORG_B },
    });
    expect(listB.statusCode).toBe(200);
    expect(JSON.stringify(listB.json())).not.toContain("Acme-only");
    expect(JSON.stringify(listB.json())).not.toContain(labelId);

    const stealCreate = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels`,
      headers: {
        authorization: `Bearer ${harness.tokenB}`,
        "content-type": "application/json",
        "x-org-id": ORG_B,
      },
      payload: { name: "Stolen", color: "#dc2626" },
    });
    expect([401, 403, 404]).toContain(stealCreate.statusCode);
    expect(JSON.stringify(stealCreate.json())).not.toContain("Acme-only");

    const useOnGlobex = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}/tasks/${TASK_B}`,
      headers: {
        authorization: `Bearer ${harness.tokenB}`,
        "content-type": "application/json",
        "x-org-id": ORG_B,
      },
      payload: { labelIds: [labelId] },
    });
    expect(useOnGlobex.statusCode).toBe(404);
    expect(errorCode(useOnGlobex.json())).toBe(ErrorCode.LABEL_NOT_FOUND);
  });

  it("forbids member and client from creating labels; client may assign on own task only", async () => {
    harness = await createHarness();
    const memberCreate = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels`,
      headers: { authorization: `Bearer ${harness.tokenMember}`, "content-type": "application/json" },
      payload: { name: "Member nope", color: "#16803c" },
    });
    expect(memberCreate.statusCode).toBe(403);
    expect(errorCode(memberCreate.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const clientCreate = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { name: "Client nope", color: "#b45309" },
    });
    expect(clientCreate.statusCode).toBe(403);
    expect(errorCode(clientCreate.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const label = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "content-type": "application/json" },
      payload: { name: "Shared", color: "#0f766e" },
    });
    expect(label.statusCode).toBe(201);
    const labelId = (label.json() as { data: { id: string } }).data.id;

    const ownTask = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { title: "Client label assign", stageId: LIST_A, taskListId: TASK_LIST_A },
    });
    expect(ownTask.statusCode).toBe(201);
    const ownId = (ownTask.json() as { data: { id: string } }).data.id;

    const assignOwn = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${ownId}`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { labelIds: [labelId] },
    });
    expect(assignOwn.statusCode).toBe(200);
    expect(
      (assignOwn.json() as { data: { labels: { id: string }[] } }).data.labels.map((row) => row.id),
    ).toEqual([labelId]);

    const assignOther = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${TASK_A}`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { labelIds: [labelId] },
    });
    expect(assignOther.statusCode).toBe(403);
    expect(errorCode(assignOther.json())).toBe(ErrorCode.AUTH_FORBIDDEN);
  });

  it("stops Globex from deleting an Acme label by id, and a real delete strips assignments", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "content-type": "application/json" },
      payload: { name: "Acme-only", color: "#185ae8" },
    });
    expect(created.statusCode).toBe(201);
    const labelId = (created.json() as { data: { id: string } }).data.id;

    const assigned = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${TASK_A}`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "content-type": "application/json" },
      payload: { labelIds: [labelId] },
    });
    expect(assigned.statusCode).toBe(200);

    const guessed = await harness.app.inject({
      method: "DELETE",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}/labels/${labelId}`,
      headers: { authorization: `Bearer ${harness.tokenB}`, "x-org-id": ORG_B },
    });
    expect(guessed.statusCode).toBe(404);
    expect(errorCode(guessed.json())).toBe(ErrorCode.LABEL_NOT_FOUND);

    const crossUrl = await harness.app.inject({
      method: "DELETE",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels/${labelId}`,
      headers: {
        authorization: `Bearer ${harness.tokenB}`,
        "x-org-id": ORG_B,
      },
    });
    expect([401, 403, 404]).toContain(crossUrl.statusCode);

    const memberDelete = await harness.app.inject({
      method: "DELETE",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels/${labelId}`,
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(memberDelete.statusCode).toBe(403);
    expect(errorCode(memberDelete.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const stillThere = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${TASK_A}`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(stillThere.statusCode).toBe(200);
    expect(
      (stillThere.json() as { data: { labels: { id: string }[] } }).data.labels.map((row) => row.id),
    ).toContain(labelId);

    const deleted = await harness.app.inject({
      method: "DELETE",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels/${labelId}`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(deleted.statusCode).toBe(200);
    expect((deleted.json() as { data: { removedFromTaskCount: number } }).data.removedFromTaskCount).toBe(1);

    const afterTask = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks/${TASK_A}`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(
      (afterTask.json() as { data: { labels: { id: string }[] } }).data.labels.map((row) => row.id),
    ).not.toContain(labelId);

    const afterList = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/labels`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(JSON.stringify(afterList.json())).not.toContain(labelId);
  });

  it("lists tasks with page envelope and never returns another org's tasks", async () => {
    harness = await createHarness();
    const listed = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/tasks?limit=50&offset=0`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(listed.statusCode).toBe(200);
    const body = listed.json() as {
      data: {
        tasks: { id: string; orgId: string }[];
        page: { limit: number; offset: number; total: number };
        stages: { id: string }[];
      };
    };
    expect(body.data.page).toEqual(
      expect.objectContaining({ limit: 50, offset: 0 }),
    );
    expect(body.data.page.total).toBeGreaterThanOrEqual(1);
    expect(body.data.stages.length).toBeGreaterThan(0);
    expect(body.data.tasks.every((row) => row.orgId === ORG_A)).toBe(true);
    expect(body.data.tasks.map((row) => row.id)).not.toContain(TASK_B);

    const cross = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}/tasks?limit=50&offset=0`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect([401, 403, 404]).toContain(cross.statusCode);
    expect(JSON.stringify(cross.json())).not.toContain(TASK_B);
  });
});
