import { apiRequest } from "../../lib/api";

export type Organization = {
  id: string;
  name: string;
  slug: string;
  role: string;
};

export function listMyOrgs(accessToken: string) {
  return apiRequest<{ organizations: Organization[] }>("/api/v1/orgs", { accessToken }).then(
    (data) => data.organizations,
  );
}

export type Project = {
  id: string;
  orgId: string;
  name: string;
  description: string;
  managerUserId?: string | null;
  categoryId?: string | null;
  statusId?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  createdAt: string;
  updatedAt: string;
};

export function listOrgProjects(accessToken: string, orgId: string) {
  return apiRequest<{ projects: Project[] }>(`/api/v1/orgs/${orgId}/projects`, {
    accessToken,
    orgId,
  }).then((data) => data.projects);
}

export function createProject(
  accessToken: string,
  orgId: string,
  body: { name: string; description?: string },
) {
  return apiRequest<Project>(`/api/v1/orgs/${orgId}/projects`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}
