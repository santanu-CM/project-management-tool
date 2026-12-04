import { apiRequest } from "../../lib/api";

export type AnnotationKind = "pin" | "rect";

export type UserRef = { id: string; name: string };

export type ProofAnnotation = {
  id: string;
  attachmentId: string;
  number: number;
  kind: AnnotationKind;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  body: string;
  author: UserRef;
  resolvedAt: string | null;
  resolvedBy: UserRef | null;
  createdAt: string;
  updatedAt: string;
};

export type ProofPermissions = {
  canAnnotate: boolean;
  canModerate: boolean;
  canResolveAny: boolean;
  canApprove: boolean;
  canUploadVersion: boolean;
};

export type ProofVersionSummary = {
  id: string;
  version: number;
  approvalStatus: "pending" | "approved" | "rejected";
  createdAt: string;
};

export type Proof = {
  proofRootId: string;
  isLatest: boolean;
  attachment: {
    id: string;
    projectId: string;
    taskId: string;
    uploadedByUserId: string;
    originalFilename: string;
    contentType: string;
    byteSize: number;
    version: number;
    approvalStatus: "pending" | "approved" | "rejected";
    createdAt: string;
    updatedAt: string;
  };
  versions: ProofVersionSummary[];
  viewUrl: { url: string; expiresAt: string };
  annotationCount: number;
  permissions: ProofPermissions;
};

export type NewAnnotation = {
  kind: AnnotationKind;
  page?: number;
  x: number;
  y: number;
  width?: number;
  height?: number;
  body: string;
};

function base(orgId: string, projectId: string, taskId: string, attachmentId: string) {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/attachments/${attachmentId}`;
}

export function getProof(accessToken: string, orgId: string, projectId: string, taskId: string, attachmentId: string) {
  return apiRequest<Proof>(`${base(orgId, projectId, taskId, attachmentId)}/proof`, { accessToken, orgId });
}

/** Follows nextCursor so the stage always has every marker (pages of 500). */
export async function listAllAnnotations(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  attachmentId: string,
) {
  const all: ProofAnnotation[] = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page: { annotations: ProofAnnotation[]; nextCursor: number | null } = await apiRequest(
      `${base(orgId, projectId, taskId, attachmentId)}/annotations?limit=500${cursor ? `&cursor=${cursor}` : ""}`,
      { accessToken, orgId },
    );
    all.push(...page.annotations);
    cursor = page.nextCursor;
  }
  return all;
}

export function createAnnotation(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  attachmentId: string,
  body: NewAnnotation,
) {
  return apiRequest<ProofAnnotation>(`${base(orgId, projectId, taskId, attachmentId)}/annotations`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function patchAnnotation(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  attachmentId: string,
  annotationId: string,
  body: { body?: string; resolved?: boolean },
) {
  return apiRequest<ProofAnnotation>(`${base(orgId, projectId, taskId, attachmentId)}/annotations/${annotationId}`, {
    method: "PATCH",
    accessToken,
    orgId,
    body,
  });
}

export function setProofApproval(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  attachmentId: string,
  status: "approved" | "rejected",
) {
  return apiRequest<Proof["attachment"]>(`${base(orgId, projectId, taskId, attachmentId)}/approval`, {
    method: "PUT",
    accessToken,
    orgId,
    body: { status },
  });
}

export function initiateProofVersionUpload(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  attachmentId: string,
  body: { filename: string; contentType: string; byteSize: number },
) {
  return apiRequest<{
    attachmentId: string;
    uploadUrl: string;
    requiredHeaders: Record<string, string>;
    expiresAt: string;
  }>(`${base(orgId, projectId, taskId, attachmentId)}/versions/uploads`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function completeProofVersionUpload(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  fromAttachmentId: string,
  body: { attachmentId: string; filename: string; contentType: string; byteSize: number },
) {
  return apiRequest<Proof["attachment"]>(`${base(orgId, projectId, taskId, fromAttachmentId)}/versions`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function deleteAnnotation(
  accessToken: string,
  orgId: string,
  projectId: string,
  taskId: string,
  attachmentId: string,
  annotationId: string,
) {
  return apiRequest<{ id: string }>(`${base(orgId, projectId, taskId, attachmentId)}/annotations/${annotationId}`, {
    method: "DELETE",
    accessToken,
    orgId,
  });
}
