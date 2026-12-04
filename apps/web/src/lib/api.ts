import { invalidateLocalSession, isAuthPath, refreshAccessTokenSingleFlight, getLiveAccessToken } from "./authSession";
import { readOrgId } from "./sessionStorage";

export type ApiErrorBody = {
  code: string;
  message?: string;
};

export type Envelope<T> = {
  success: boolean;
  data: T | null;
  error: ApiErrorBody | null;
};

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
    this.name = "ApiError";
  }
}

type RequestOptions = {
  method?: string;
  body?: unknown;
  accessToken?: string | null;
  orgId?: string | null;
  /** Internal: set after one silent refresh retry. */
  _retried?: boolean;
};

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  // Only set JSON content-type when a body is present - Fastify rejects
  // Content-Type: application/json with an empty body (DELETE/GET).
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  // Prefer the live AuthContext token over a stale closure value from React Query.
  const accessToken = getLiveAccessToken() ?? options.accessToken ?? null;
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  const orgId = options.orgId === undefined ? readOrgId() : options.orgId;
  if (orgId) {
    headers["X-Org-Id"] = orgId;
  }

  const response = await fetch(path, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  let payload: Envelope<T> | null = null;
  try {
    payload = (await response.json()) as Envelope<T>;
  } catch {
    throw new ApiError("INTERNAL_ERROR", response.status);
  }

  const unauthorized =
    response.status === 401 || payload.error?.code === "AUTH_UNAUTHORIZED";

  if (unauthorized && !isAuthPath(path) && !options._retried) {
    try {
      const nextAccess = await refreshAccessTokenSingleFlight();
      return apiRequest<T>(path, {
        ...options,
        accessToken: nextAccess,
        _retried: true,
      });
    } catch {
      invalidateLocalSession();
      throw new ApiError(payload.error?.code ?? "AUTH_UNAUTHORIZED", 401);
    }
  }

  if (!response.ok || !payload.success || payload.data === null) {
    throw new ApiError(payload.error?.code ?? "INTERNAL_ERROR", response.status);
  }

  return payload.data;
}
