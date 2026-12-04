import { apiRequest } from "../../lib/api";
import type { BoardTask, TaskPriority } from "../board/api";

export function getTask(accessToken: string, orgId: string, projectId: string, taskId: string) {
  return apiRequest<BoardTask>(`/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}`, {
    accessToken,
    orgId,
  });
}

export function patchTask(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  body: {
    title?: string;
    description?: string;
    taskListId?: string;
    assigneeUserIds?: string[];
    dueDate?: string | null;
    startDate?: string | null;
    priority?: TaskPriority;
    labelIds?: string[];
  },
) {
  return apiRequest<BoardTask>(`/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}`, {
    method: "PATCH",
    accessToken,
    orgId,
    body,
  });
}

export type TaskComment = {
  id: string;
  orgId: string;
  taskId: string;
  authorId: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  attachments: TaskAttachment[];
};

export function listComments(accessToken: string, orgId: string, projectId: string, taskId: string) {
  return apiRequest<{ comments: TaskComment[] }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/comments`,
    { accessToken, orgId },
  ).then((data) => data.comments);
}

export function createComment(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  body: { body: string; attachmentIds?: string[] },
) {
  return apiRequest<TaskComment>(`/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/comments`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function patchComment(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  commentId: string,
  body: { body: string; attachmentIds?: string[] },
) {
  return apiRequest<TaskComment>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/comments/${commentId}`,
    { method: "PATCH", accessToken, orgId, body },
  );
}

export function deleteComment(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  commentId: string,
) {
  return apiRequest<{ id: string }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/comments/${commentId}`,
    { method: "DELETE", accessToken, orgId },
  );
}

export type TaskAttachment = {
  id: string;
  orgId: string;
  projectId: string;
  taskId: string;
  commentId: string | null;
  uploadedByUserId: string;
  originalFilename: string;
  contentType: string;
  byteSize: number;
  version: number;
  approvalStatus: string;
  createdAt: string;
  updatedAt: string;
};

export function listAttachments(accessToken: string, orgId: string, projectId: string, taskId: string) {
  return apiRequest<{ attachments: TaskAttachment[] }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/attachments`,
    { accessToken, orgId },
  ).then((data) => data.attachments);
}

export type InitiateUpload = {
  attachmentId: string;
  uploadUrl: string;
  requiredHeaders: Record<string, string>;
  expiresAt: string;
};

export function initiateUpload(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  body: { filename: string; contentType: string; byteSize: number },
) {
  return apiRequest<InitiateUpload>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/attachments/uploads`,
    { method: "POST", accessToken, orgId, body },
  );
}

export function completeUpload(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  body: { attachmentId: string; filename: string; contentType: string; byteSize: number; purpose?: "files" },
) {
  return apiRequest<TaskAttachment>(`/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/attachments`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function downloadAttachment(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  attachmentId: string,
) {
  return apiRequest<{ id: string; downloadUrl: string; expiresAt: string }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/attachments/${attachmentId}/download`,
    { accessToken, orgId },
  );
}

export function deleteAttachment(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  attachmentId: string,
) {
  return apiRequest<{ id: string }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/attachments/${attachmentId}`,
    { method: "DELETE", accessToken, orgId },
  );
}

export async function putPresignedFile(uploadUrl: string, file: File, headers: Record<string, string>) {
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers,
    body: file,
  });
  if (!response.ok) {
    throw new Error("UPLOAD_PUT_FAILED");
  }
}

export type TimeEntry = {
  id: string;
  orgId: string;
  projectId: string;
  taskId: string;
  userId: string;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  billable: boolean;
  source: "timer" | "manual" | "import";
  createdAt: string;
  updatedAt: string;
};

export function listTimeEntries(accessToken: string, orgId: string, projectId: string, taskId: string) {
  return apiRequest<{ timeEntries: TimeEntry[] }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/time-entries`,
    { accessToken, orgId },
  ).then((data) => data.timeEntries);
}

export function getOrgTimer(accessToken: string, orgId: string) {
  return apiRequest<{ timer: TimeEntry | null }>(`/api/v1/orgs/${orgId}/timer`, {
    accessToken,
    orgId,
  });
}

export function startTimer(accessToken: string, orgId: string, projectId: string, taskId: string) {
  return apiRequest<TimeEntry>(`/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/timer/start`, {
    method: "POST",
    accessToken,
    orgId,
    body: {},
  });
}

export function stopTimer(accessToken: string, orgId: string) {
  return apiRequest<TimeEntry>(`/api/v1/orgs/${orgId}/timer/stop`, {
    method: "POST",
    accessToken,
    orgId,
    body: {},
  });
}

export function createManualEntry(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  body: { startedAt: string; endedAt: string; billable?: boolean },
) {
  return apiRequest<TimeEntry>(`/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/time-entries`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export type TaskHistoryEntry = {
  id: string;
  orgId: string | null;
  taskId: string | null;
  actorUserId: string | null;
  action: string;
  createdAt: string;
  metadata: Record<string, unknown>;
};

export function listTaskHistory(accessToken: string, orgId: string, projectId: string, taskId: string) {
  return apiRequest<{ history: TaskHistoryEntry[] }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/history`,
    { accessToken, orgId },
  ).then((data) => data.history);
}
