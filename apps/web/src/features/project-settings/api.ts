import { apiRequest } from "../../lib/api";

export type ProjectCategory = {
  id: string;
  orgId: string;
  name: string;
  color: string;
  createdAt: string;
  updatedAt: string;
};

export type ProjectStatus = {
  id: string;
  orgId: string;
  name: string;
  position: number;
  createdAt: string;
  updatedAt: string;
};

export type ProjectDetail = {
  id: string;
  orgId: string;
  name: string;
  description: string;
  managerUserId: string | null;
  manager: { userId: string; name: string; email: string } | null;
  categoryId: string | null;
  category: { id: string; name: string; color: string } | null;
  statusId: string | null;
  status: { id: string; name: string } | null;
  startDate: string | null;
  endDate: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PatchProjectBody = {
  name?: string;
  description?: string;
  managerUserId?: string | null;
  categoryId?: string | null;
  statusId?: string | null;
  startDate?: string | null;
  endDate?: string | null;
};

export function getProject(accessToken: string, orgId: string, projectId: string) {
  return apiRequest<ProjectDetail>(`/api/v1/orgs/${orgId}/projects/${projectId}`, {
    accessToken,
    orgId,
  });
}

export function patchProject(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: PatchProjectBody,
) {
  return apiRequest<ProjectDetail>(`/api/v1/orgs/${orgId}/projects/${projectId}`, {
    method: "PATCH",
    accessToken,
    orgId,
    body,
  });
}

export function listProjectCategories(accessToken: string, orgId: string) {
  return apiRequest<{ categories: ProjectCategory[] }>(
    `/api/v1/orgs/${orgId}/project-categories`,
    { accessToken, orgId },
  ).then((data) => data.categories);
}

export function createProjectCategory(
  accessToken: string,
  orgId: string,
  body: { name: string; color?: string },
) {
  return apiRequest<ProjectCategory>(`/api/v1/orgs/${orgId}/project-categories`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function listProjectStatuses(accessToken: string, orgId: string) {
  return apiRequest<{ statuses: ProjectStatus[] }>(`/api/v1/orgs/${orgId}/project-statuses`, {
    accessToken,
    orgId,
  }).then((data) => data.statuses);
}

export function createProjectStatus(accessToken: string, orgId: string, body: { name: string }) {
  return apiRequest<ProjectStatus>(`/api/v1/orgs/${orgId}/project-statuses`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}
