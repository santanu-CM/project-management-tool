export function canCreateTasks(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager" || role === "member" || role === "client";
}

export function canWriteTasks(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager" || role === "member";
}

/** Project-level label creation - admin|manager only (not task ownership). */
export function canCreateLabels(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager";
}

/** Board column (Kanban status/stage) create/rename/reorder/delete - admin|manager only. */
export function canManageStages(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager";
}

export function canMutateTask(
  role: string | undefined | null,
  userId: string | undefined | null,
  createdByUserId: string | null | undefined,
): boolean {
  if (canWriteTasks(role)) {
    return true;
  }
  return role === "client" && Boolean(userId) && userId === createdByUserId;
}
