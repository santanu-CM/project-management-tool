/** Org admin/manager may create projects - matches backend requireOrgRoles. */
export function canCreateProjects(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager";
}

/** Project settings (title, dates, manager, category, status, members) - admin|manager. */
export function canEditProjectSettings(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager";
}

/** Task-list containers: create/rename/reorder/delete - admin|manager only. */
export function canManageTaskLists(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager";
}

/** Project members add/remove - admin|manager only. */
export function canManageProjectMembers(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager";
}
