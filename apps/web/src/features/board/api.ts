import { apiRequest } from "../../lib/api";

export type TaskPriority = "none" | "low" | "medium" | "high" | "urgent";

export type BoardLabel = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  color: string;
};

export type BoardTask = {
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
  dueDate: string | null;
  startDate: string | null;
  endDate: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  labels: BoardLabel[];
  commentCount: number;
  loggedSeconds: number;
};

/** Project task-list container (not a Kanban stage/column). */
export type TaskListContainer = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  position: number;
  createdAt: string;
  updatedAt: string;
};

export type BoardList = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  position: number;
  isDoneColumn: boolean;
  createdAt: string;
  updatedAt: string;
  tasks: BoardTask[];
  /** True live total for this column (not tasks.length of the loaded prefix). */
  taskCount: number;
  hasMore: boolean;
  nextOffset: number;
};

export type BoardData = {
  lists: BoardList[];
  labels: BoardLabel[];
  limitPerColumn?: number;
};

/** Server move contract - replaces raw index. */
export type MovePlacement =
  | { place: "end" }
  | { afterTaskId: string | null }
  | { beforeTaskId: string };

export type BoardColumnPage = {
  stageId: string;
  tasks: BoardTask[];
  taskCount: number;
  hasMore: boolean;
  nextOffset: number;
  page: { limit: number; offset: number; total: number };
};

export type OrgMember = {
  orgId: string;
  userId: string;
  role: string;
  email: string;
  name: string;
  disabledAt?: string | null;
};

export function getBoard(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskListId?: string | null,
  limitPerColumn?: number,
) {
  const params = new URLSearchParams();
  if (taskListId && taskListId !== "all") {
    params.set("taskListId", taskListId);
  }
  if (limitPerColumn != null) {
    params.set("limitPerColumn", String(limitPerColumn));
  }
  const query = params.toString() ? `?${params.toString()}` : "";
  return apiRequest<BoardData>(`/api/v1/orgs/${orgId}/projects/${projectId}/board${query}`, {
    accessToken,
    orgId,
  });
}

export function listBoardColumnTasks(
  accessToken: string,
  orgId: string,
  projectId: string,
  stageId: string,
  opts: { taskListId?: string | null; limit?: number; offset: number },
) {
  const params = new URLSearchParams();
  params.set("offset", String(opts.offset));
  if (opts.limit != null) {
    params.set("limit", String(opts.limit));
  }
  if (opts.taskListId && opts.taskListId !== "all") {
    params.set("taskListId", opts.taskListId);
  }
  return apiRequest<BoardColumnPage>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/board/columns/${stageId}/tasks?${params.toString()}`,
    { accessToken, orgId },
  );
}

export function listTaskLists(accessToken: string, orgId: string, projectId: string) {
  return apiRequest<{ taskLists: TaskListContainer[] }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/task-lists`,
    { accessToken, orgId },
  ).then((data) => data.taskLists);
}

export function createTaskList(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: { name: string },
) {
  return apiRequest<TaskListContainer>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/task-lists`,
    {
      method: "POST",
      accessToken,
      orgId,
      body,
    },
  );
}

export function patchTaskList(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskListId: string,
  body: { name: string },
) {
  return apiRequest<TaskListContainer>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/task-lists/${taskListId}`,
    {
      method: "PATCH",
      accessToken,
      orgId,
      body,
    },
  );
}

export function deleteTaskList(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskListId: string,
) {
  return apiRequest<{ deleted: boolean }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/task-lists/${taskListId}`,
    {
      method: "DELETE",
      accessToken,
      orgId,
    },
  );
}

export function reorderTaskLists(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: { orderedIds: string[] },
) {
  return apiRequest<{ taskLists: TaskListContainer[] }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/task-lists/reorder`,
    {
      method: "POST",
      accessToken,
      orgId,
      body,
    },
  );
}

export function listLabels(accessToken: string, orgId: string, projectId: string) {
  return apiRequest<{ labels: BoardLabel[] }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/labels`,
    { accessToken, orgId },
  ).then((data) => data.labels);
}

export function createLabel(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: { name: string; color?: string },
) {
  return apiRequest<BoardLabel>(`/api/v1/orgs/${orgId}/projects/${projectId}/labels`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function deleteLabel(accessToken: string, orgId: string, projectId: string, labelId: string) {
  return apiRequest<BoardLabel & { removedFromTaskCount: number }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/labels/${labelId}`,
    {
      method: "DELETE",
      accessToken,
      orgId,
    },
  );
}

export type StageRecord = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  position: number;
  isDoneColumn: boolean;
  createdAt: string;
  updatedAt: string;
};

export function createStage(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: { name: string; isDoneColumn?: boolean },
) {
  return apiRequest<StageRecord>(`/api/v1/orgs/${orgId}/projects/${projectId}/stages`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function patchStage(
  accessToken: string,
  orgId: string,
  projectId: string,
  stageId: string,
  body: { name?: string; isDoneColumn?: boolean },
) {
  return apiRequest<StageRecord>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/stages/${stageId}`,
    {
      method: "PATCH",
      accessToken,
      orgId,
      body,
    },
  );
}

export function deleteStage(
  accessToken: string,
  orgId: string,
  projectId: string,
  stageId: string,
) {
  return apiRequest<{ deleted: boolean }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/stages/${stageId}`,
    {
      method: "DELETE",
      accessToken,
      orgId,
    },
  );
}

export function reorderStages(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: { orderedIds: string[] },
) {
  return apiRequest<{ stages: StageRecord[] }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/stages/reorder`,
    {
      method: "POST",
      accessToken,
      orgId,
      body,
    },
  );
}

export function moveTask(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  body: { stageId: string } & MovePlacement,
) {
  return apiRequest<BoardTask>(`/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/move`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function createTask(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: { title: string; stageId: string; taskListId: string; parentTaskId?: string },
) {
  return apiRequest<BoardTask>(`/api/v1/orgs/${orgId}/projects/${projectId}/tasks`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function deleteTask(accessToken: string, orgId: string, projectId: string, taskId: string) {
  return apiRequest<{ deleted: boolean }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}`,
    {
      method: "DELETE",
      accessToken,
      orgId,
    },
  );
}

export function listOrgMembers(accessToken: string, orgId: string) {
  // Assignee pickers / overview need a broad roster; API max is 100.
  return apiRequest<{ members: OrgMember[]; page: { total: number } }>(
    `/api/v1/orgs/${orgId}/members?limit=100&offset=0`,
    {
      accessToken,
      orgId,
    },
  ).then((data) => data.members);
}
