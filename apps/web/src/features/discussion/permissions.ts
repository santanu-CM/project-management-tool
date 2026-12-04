export function canWriteDiscussions(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager" || role === "member" || role === "client";
}

export function canModerateDiscussionMessages(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager";
}

/** Archive / trash / restore / category CRUD - admin|manager only. */
export function canModerateDiscussionLifecycle(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager";
}

export function canMutateDiscussionMessage(
  role: string | undefined | null,
  userId: string | undefined | null,
  authorId: string,
): boolean {
  return userId === authorId || canModerateDiscussionMessages(role);
}

/** Title edit: topic creator OR admin|manager (same shape as message mutate). */
export function canEditDiscussionTitle(
  role: string | undefined | null,
  userId: string | undefined | null,
  createdByUserId: string | null | undefined,
): boolean {
  if (canModerateDiscussionLifecycle(role)) return true;
  return Boolean(userId && createdByUserId && userId === createdByUserId);
}

export type DiscussionLifecycleView = "active" | "archived" | "trashed";

export function isDiscussionWritable(topic: {
  archivedAt: string | null;
  deletedAt: string | null;
}): boolean {
  return !topic.archivedAt && !topic.deletedAt;
}
