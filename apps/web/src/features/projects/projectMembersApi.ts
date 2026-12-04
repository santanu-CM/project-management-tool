import { apiRequest } from "../../lib/api";

export type ProjectMember = {
  orgId: string;
  projectId: string;
  userId: string;
  role: string;
  email: string;
  name: string;
};

export function listProjectMembers(accessToken: string, orgId: string, projectId: string) {
  return apiRequest<{ members: ProjectMember[] }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/members`,
    {
      accessToken,
      orgId,
    },
  ).then((data) => data.members);
}

export function addProjectMember(
  accessToken: string,
  orgId: string,
  projectId: string,
  userId: string,
) {
  return apiRequest<ProjectMember>(`/api/v1/orgs/${orgId}/projects/${projectId}/members`, {
    method: "POST",
    accessToken,
    orgId,
    body: { userId },
  });
}

export function removeProjectMember(
  accessToken: string,
  orgId: string,
  projectId: string,
  userId: string,
) {
  return apiRequest<{ removed: boolean }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/members/${userId}`,
    {
      method: "DELETE",
      accessToken,
      orgId,
    },
  );
}
