export function discussionProofKey(
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
) {
  return ["discussion-proof", orgId, projectId, discussionId, attachmentId] as const;
}

export function discussionProofAnnotationsKey(
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
) {
  return ["discussion-proof-annotations", orgId, projectId, discussionId, attachmentId] as const;
}
