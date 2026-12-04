export function subscribersKey(orgId: string, projectId: string, discussionId: string) {
  return ["discussion-subscribers", orgId, projectId, discussionId] as const;
}

export function messagesKey(orgId: string, projectId: string, discussionId: string) {
  return ["discussion-messages", orgId, projectId, discussionId] as const;
}

export function repliesKey(
  orgId: string,
  projectId: string,
  discussionId: string,
  parentMessageId: string,
) {
  return ["discussion-replies", orgId, projectId, discussionId, parentMessageId] as const;
}
