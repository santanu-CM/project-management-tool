import { apiRequest } from "../../lib/api";

export type GanttTask = {
  id: string;
  orgId: string;
  projectId: string;
  stageId: string;
  parentTaskId: string | null;
  number: number;
  title: string;
  priority: string;
  position: number;
  assigneeUserIds: string[];
  createdByUserId: string | null;
  dueDate: string | null;
  startDate: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type GanttDependency = {
  id: string;
  orgId: string;
  predecessorId: string;
  successorId: string;
  type: string;
  createdAt: string;
  updatedAt: string;
};

export type GanttData = {
  tasks: GanttTask[];
  dependencies: GanttDependency[];
};

export function getGantt(accessToken: string, orgId: string, projectId: string) {
  return apiRequest<GanttData>(`/api/v1/orgs/${orgId}/projects/${projectId}/gantt`, {
    accessToken,
    orgId,
  });
}

export function createDependency(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: { predecessorId: string; successorId: string },
) {
  return apiRequest<GanttDependency>(`/api/v1/orgs/${orgId}/projects/${projectId}/dependencies`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function deleteDependency(
  accessToken: string,
  orgId: string,
  projectId: string,
  dependencyId: string,
) {
  return apiRequest<{ id: string }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/dependencies/${dependencyId}`,
    {
      method: "DELETE",
      accessToken,
      orgId,
    },
  );
}
