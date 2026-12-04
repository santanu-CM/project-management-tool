export function proofKey(orgId: string, projectId: string, taskId: string, attachmentId: string) {
  return ["proof", orgId, projectId, taskId, attachmentId] as const;
}

export function annotationsKey(orgId: string, projectId: string, taskId: string, attachmentId: string) {
  return ["proof-annotations", orgId, projectId, taskId, attachmentId] as const;
}

/** Same shapes as TaskDetailPanel's private keys, so realtime can refresh them. */
export function taskAttachmentsKey(orgId: string, projectId: string, taskId: string) {
  return ["attachments", orgId, projectId, taskId] as const;
}

export function taskHistoryKey(orgId: string, projectId: string, taskId: string) {
  return ["task-history", orgId, projectId, taskId] as const;
}
