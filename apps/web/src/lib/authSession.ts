import {
  clearSession,
  readRefreshToken,
  writeRefreshToken,
} from "./sessionStorage";

type AuthSessionHooks = {
  /** Current in-memory access token (React state mirror). */
  getAccessToken: () => string | null;
  /** Persist a new access token into React state. */
  setAccessToken: (token: string | null) => void;
  /** Clear local session when refresh fails (redirect handled by ProtectedRoute). */
  onSessionInvalid: () => void;
};

let hooks: AuthSessionHooks | null = null;
let refreshInFlight: Promise<string> | null = null;

export function bindAuthSession(next: AuthSessionHooks | null): void {
  hooks = next;
}

export function getLiveAccessToken(): string | null {
  return hooks?.getAccessToken() ?? null;
}

const AUTH_PATHS = [
  "/api/v1/auth/login",
  "/api/v1/auth/refresh",
  "/api/v1/auth/logout",
  "/api/v1/auth/password-reset/request",
  "/api/v1/auth/password-reset/confirm",
  "/api/v1/invites/accept",
];

export function isAuthPath(path: string): boolean {
  return AUTH_PATHS.some((prefix) => path === prefix || path.startsWith(`${prefix}?`));
}

type RefreshEnvelope = {
  success: boolean;
  data: { accessToken: string; refreshToken: string } | null;
  error: { code: string } | null;
};

/**
 * Single-flight refresh: concurrent 401s share one POST /auth/refresh.
 * Refresh tokens rotate server-side - parallel refresh would revoke siblings.
 */
export async function refreshAccessTokenSingleFlight(): Promise<string> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    const refreshToken = readRefreshToken();
    if (!refreshToken) {
      throw new Error("NO_REFRESH_TOKEN");
    }

    const response = await fetch("/api/v1/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    });

    let payload: RefreshEnvelope | null = null;
    try {
      payload = (await response.json()) as RefreshEnvelope;
    } catch {
      throw new Error("REFRESH_PARSE_FAILED");
    }

    if (!response.ok || !payload.success || !payload.data) {
      throw new Error(payload.error?.code ?? "AUTH_REFRESH_FAILED");
    }

    writeRefreshToken(payload.data.refreshToken);
    hooks?.setAccessToken(payload.data.accessToken);
    return payload.data.accessToken;
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

export function invalidateLocalSession(): void {
  clearSession();
  hooks?.setAccessToken(null);
  hooks?.onSessionInvalid();
}
