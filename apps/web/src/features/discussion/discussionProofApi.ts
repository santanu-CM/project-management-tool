import { apiRequest } from "../../lib/api";
import type { NewAnnotation, Proof, ProofAnnotation, ProofPermissions } from "../proofing/api";

export type { NewAnnotation, ProofAnnotation, ProofPermissions };

export type DiscussionProof = Omit<Proof, "attachment"> & {
  attachment: Omit<Proof["attachment"], "taskId"> & { discussionId: string };
};

function base(orgId: string, projectId: string, discussionId: string, attachmentId: string) {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/attachments/${attachmentId}`;
}

export function getDiscussionProof(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
) {
  return apiRequest<DiscussionProof>(`${base(orgId, projectId, discussionId, attachmentId)}/proof`, {
    accessToken,
    orgId,
  });
}

export async function listAllDiscussionProofAnnotations(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
) {
  const all: ProofAnnotation[] = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page: { annotations: ProofAnnotation[]; nextCursor: number | null } = await apiRequest(
      `${base(orgId, projectId, discussionId, attachmentId)}/annotations?limit=500${cursor ? `&cursor=${cursor}` : ""}`,
      { accessToken, orgId },
    );
    all.push(...page.annotations);
    cursor = page.nextCursor;
  }
  return all;
}

export function createDiscussionProofAnnotation(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
  body: NewAnnotation,
) {
  return apiRequest<ProofAnnotation>(`${base(orgId, projectId, discussionId, attachmentId)}/annotations`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function patchDiscussionProofAnnotation(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
  annotationId: string,
  body: { body?: string; resolved?: boolean },
) {
  return apiRequest<ProofAnnotation>(
    `${base(orgId, projectId, discussionId, attachmentId)}/annotations/${annotationId}`,
    { method: "PATCH", accessToken, orgId, body },
  );
}

export function deleteDiscussionProofAnnotation(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
  annotationId: string,
) {
  return apiRequest<{ id: string }>(
    `${base(orgId, projectId, discussionId, attachmentId)}/annotations/${annotationId}`,
    { method: "DELETE", accessToken, orgId },
  );
}

export function setDiscussionProofApproval(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
  status: "approved" | "rejected",
) {
  return apiRequest<DiscussionProof["attachment"]>(
    `${base(orgId, projectId, discussionId, attachmentId)}/approval`,
    { method: "PUT", accessToken, orgId, body: { status } },
  );
}

export function initiateDiscussionProofVersionUpload(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
  body: { filename: string; contentType: string; byteSize: number },
) {
  return apiRequest<{
    attachmentId: string;
    uploadUrl: string;
    requiredHeaders: Record<string, string>;
    expiresAt: string;
  }>(`${base(orgId, projectId, discussionId, attachmentId)}/versions/uploads`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function completeDiscussionProofVersionUpload(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  fromAttachmentId: string,
  body: { attachmentId: string; filename: string; contentType: string; byteSize: number },
) {
  return apiRequest<DiscussionProof["attachment"]>(
    `${base(orgId, projectId, discussionId, fromAttachmentId)}/versions`,
    { method: "POST", accessToken, orgId, body },
  );
}
