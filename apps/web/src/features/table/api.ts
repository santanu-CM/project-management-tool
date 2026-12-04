import { apiRequest } from "../../lib/api";
import type { BoardTask, StageRecord, TaskPriority } from "../board/api";

export const TABLE_PAGE_SIZE = 50;

export function tableTasksQueryPrefix(orgId: string, projectId: string) {
  return ["project-tasks", orgId, projectId] as const;
}

export type PageMeta = {
  limit: number;
  offset: number;
  total: number;
};

export type DueFilterParam = "overdue" | "hasDate" | "none";
export type SortKeyParam = "title" | "dueDate" | "priority" | "position";
export type SortDirParam = "asc" | "desc";

export type ListProjectTasksParams = {
  limit?: number;
  offset?: number;
  taskListId?: string | null;
  stageId?: string | null;
  parentTaskId?: string | null;
  assignee?: "unassigned" | string | null;
  priority?: TaskPriority | null;
  due?: DueFilterParam | null;
  today?: string | null;
  sort?: SortKeyParam;
  sortDir?: SortDirParam;
};

export type ListProjectTasksResult = {
  tasks: BoardTask[];
  stages: StageRecord[];
  page: PageMeta;
};

export function listProjectTasks(
  accessToken: string,
  orgId: string,
  projectId: string,
  params: ListProjectTasksParams = {},
) {
  const query = new URLSearchParams();
  query.set("limit", String(params.limit ?? TABLE_PAGE_SIZE));
  query.set("offset", String(params.offset ?? 0));
  query.set("sort", params.sort ?? "position");
  query.set("sortDir", params.sortDir ?? "asc");
  if (params.taskListId) {
    query.set("taskListId", params.taskListId);
  }
  if (params.stageId) {
    query.set("stageId", params.stageId);
  }
  if (params.parentTaskId) {
    query.set("parentTaskId", params.parentTaskId);
  }
  if (params.assignee) {
    query.set("assignee", params.assignee);
  }
  if (params.priority) {
    query.set("priority", params.priority);
  }
  if (params.due) {
    query.set("due", params.due);
  }
  if (params.today) {
    query.set("today", params.today);
  }
  return apiRequest<ListProjectTasksResult>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks?${query.toString()}`,
    { accessToken, orgId },
  );
}
