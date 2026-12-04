import { apiRequest, ApiError } from "../../lib/api";
import { getLiveAccessToken, invalidateLocalSession, refreshAccessTokenSingleFlight } from "../../lib/authSession";
import { readOrgId } from "../../lib/sessionStorage";
import type { OrgMember } from "../board/api";

export type OrgRole = "admin" | "manager" | "member" | "client";

export type InviteStatus = "pending" | "accepted" | "expired" | "revoked";

export type OrgInvite = {
  id: string;
  orgId: string;
  email: string;
  role: OrgRole;
  status: InviteStatus | string;
  expiresAt: string;
  createdAt: string;
  invitedByUserId: string;
  invitedByName: string;
};

export type PageMeta = {
  limit: number;
  offset: number;
  total: number;
};

export type { OrgMember };

export const TEAM_PAGE_SIZE = 50;

function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") {
      continue;
    }
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export function listOrgMembers(
  accessToken: string,
  orgId: string,
  params: { limit?: number; offset?: number; q?: string } = {},
) {
  const qs = queryString({
    limit: params.limit ?? TEAM_PAGE_SIZE,
    offset: params.offset ?? 0,
    q: params.q?.trim() || undefined,
  });
  return apiRequest<{ members: OrgMember[]; page: PageMeta }>(`/api/v1/orgs/${orgId}/members${qs}`, {
    accessToken,
    orgId,
  });
}

export function listOrgInvites(
  accessToken: string,
  orgId: string,
  params: { limit?: number; offset?: number; q?: string; status?: InviteStatus } = {},
) {
  const qs = queryString({
    limit: params.limit ?? TEAM_PAGE_SIZE,
    offset: params.offset ?? 0,
    q: params.q?.trim() || undefined,
    status: params.status,
  });
  return apiRequest<{ invites: OrgInvite[]; page: PageMeta }>(`/api/v1/orgs/${orgId}/invites${qs}`, {
    accessToken,
    orgId,
  });
}

export function createOrgInvite(
  accessToken: string,
  orgId: string,
  body: { email: string; role: OrgRole },
) {
  return apiRequest<OrgInvite>(`/api/v1/orgs/${orgId}/invites`, {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function setOrgMemberDisabled(
  accessToken: string,
  orgId: string,
  userId: string,
  disabled: boolean,
) {
  return apiRequest<{
    member: { orgId: string; userId: string; role: string; disabledAt: string | null };
  }>(`/api/v1/orgs/${orgId}/members/${userId}`, {
    method: "PATCH",
    accessToken,
    orgId,
    body: { disabled },
  }).then((data) => data.member);
}

/** Full filtered CSV (not page-scoped). Triggers browser download. */
export async function downloadOrgMembersExport(
  accessToken: string,
  orgId: string,
  q: string,
  filenameFallback: string,
): Promise<void> {
  const run = async (token: string) => {
    const qs = queryString({ q: q.trim() || undefined });
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      "X-Org-Id": orgId || readOrgId() || "",
    };
    return fetch(`/api/v1/orgs/${orgId}/members/export${qs}`, { headers });
  };

  let token = getLiveAccessToken() ?? accessToken;
  let response = await run(token);
  if (response.status === 401) {
    try {
      token = await refreshAccessTokenSingleFlight();
      response = await run(token);
    } catch {
      invalidateLocalSession();
      throw new ApiError("AUTH_UNAUTHORIZED", 401);
    }
  }

  if (!response.ok) {
    let code = "INTERNAL_ERROR";
    try {
      const payload = (await response.json()) as { error?: { code?: string } };
      code = payload.error?.code ?? code;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(code, response.status);
  }

  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match?.[1] ?? filenameFallback;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
