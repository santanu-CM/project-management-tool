import type { OrgRole } from "./api";

/** Matches backend admin|manager invite/write guards. */
export function canManageTeam(role: string | undefined | null): boolean {
  return role === "admin" || role === "manager";
}

/** Roles the actor may assign on invite (managers cannot invite admin). */
export function inviteRolesForActor(role: string | undefined | null): OrgRole[] {
  if (role === "admin") {
    return ["admin", "manager", "member", "client"];
  }
  if (role === "manager") {
    return ["manager", "member", "client"];
  }
  return [];
}
