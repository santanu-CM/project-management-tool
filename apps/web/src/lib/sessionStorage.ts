const REFRESH_KEY = "cm.pm.refreshToken";
const USER_KEY = "cm.pm.sessionUser";
const ORG_KEY = "cm.pm.orgId";
const PROJECT_KEY = "cm.pm.projectId";

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  timezone: string;
  orgs: { orgId: string; role: string }[];
  isPlatformSuperAdmin: boolean;
};

export function readRefreshToken(): string | null {
  return sessionStorage.getItem(REFRESH_KEY);
}

export function writeRefreshToken(token: string): void {
  sessionStorage.setItem(REFRESH_KEY, token);
}

export function clearRefreshToken(): void {
  sessionStorage.removeItem(REFRESH_KEY);
}

export function readSessionUser(): SessionUser | null {
  const raw = sessionStorage.getItem(USER_KEY);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as SessionUser;
  } catch {
    return null;
  }
}

export function writeSessionUser(user: SessionUser): void {
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSessionUser(): void {
  sessionStorage.removeItem(USER_KEY);
}

export function readOrgId(): string | null {
  return sessionStorage.getItem(ORG_KEY);
}

export function writeOrgId(orgId: string): void {
  sessionStorage.setItem(ORG_KEY, orgId);
}

export function clearOrgId(): void {
  sessionStorage.removeItem(ORG_KEY);
}

export function readProjectId(): string | null {
  return sessionStorage.getItem(PROJECT_KEY);
}

export function writeProjectId(projectId: string): void {
  sessionStorage.setItem(PROJECT_KEY, projectId);
}

export function clearProjectId(): void {
  sessionStorage.removeItem(PROJECT_KEY);
}

export function clearSession(): void {
  clearRefreshToken();
  clearSessionUser();
  clearOrgId();
  clearProjectId();
}
