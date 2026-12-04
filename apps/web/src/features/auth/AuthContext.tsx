import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { bindAuthSession, refreshAccessTokenSingleFlight } from "../../lib/authSession";
import type { SessionUser } from "../../lib/sessionStorage";
import {
  clearSession,
  readRefreshToken,
  readSessionUser,
  writeRefreshToken,
  writeSessionUser,
} from "../../lib/sessionStorage";
import { loginRequest, logoutRequest, toSessionUser, type LoginResponse } from "./api";

type AuthContextValue = {
  ready: boolean;
  accessToken: string | null;
  user: SessionUser | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Merge profile changes (e.g. time zone) into the session user. */
  updateUser: (changes: Partial<Pick<SessionUser, "name" | "timezone">>) => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [user, setUser] = useState<SessionUser | null>(null);
  const accessTokenRef = useRef<string | null>(null);
  const queryClient = useQueryClient();

  const setAccessTokenBoth = useCallback((token: string | null) => {
    accessTokenRef.current = token;
    setAccessToken(token);
  }, []);

  const clearAuthState = useCallback(() => {
    clearSession();
    accessTokenRef.current = null;
    setAccessToken(null);
    setUser(null);
    // Cached queries are keyed by org, not by user. Without this the next
    // person to sign in on this tab briefly sees the previous user's data.
    queryClient.clear();
  }, [queryClient]);

  useEffect(() => {
    bindAuthSession({
      getAccessToken: () => accessTokenRef.current,
      setAccessToken: setAccessTokenBoth,
      onSessionInvalid: () => {
        accessTokenRef.current = null;
        setAccessToken(null);
        setUser(null);
        queryClient.clear();
      },
    });
    return () => {
      bindAuthSession(null);
    };
  }, [queryClient, setAccessTokenBoth]);

  const applyLogin = useCallback(
    (data: LoginResponse) => {
      const nextUser = toSessionUser(data);
      queryClient.clear();
      writeRefreshToken(data.refreshToken);
      writeSessionUser(nextUser);
      setAccessTokenBoth(data.accessToken);
      setUser(nextUser);
    },
    [queryClient, setAccessTokenBoth],
  );

  useEffect(() => {
    const refreshToken = readRefreshToken();
    const storedUser = readSessionUser();
    if (!refreshToken || !storedUser) {
      clearSession();
      setReady(true);
      return;
    }

    let cancelled = false;
    // Single-flight: refresh tokens rotate server-side, so a second parallel
    // refresh (StrictMode double effect, or a 401 retry racing bootstrap) would
    // present an already-revoked token and log the user out.
    void refreshAccessTokenSingleFlight()
      .then((nextAccessToken) => {
        if (cancelled) {
          return;
        }
        setAccessTokenBoth(nextAccessToken);
        setUser(storedUser);
      })
      .catch(() => {
        if (!cancelled) {
          clearAuthState();
        }
      })
      .finally(() => {
        if (!cancelled) {
          setReady(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [clearAuthState, setAccessTokenBoth]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const data = await loginRequest({ email, password });
      applyLogin(data);
    },
    [applyLogin],
  );

  const signOut = useCallback(async () => {
    const refreshToken = readRefreshToken();
    if (refreshToken) {
      try {
        await logoutRequest(refreshToken);
      } catch {
        // Session is cleared locally either way.
      }
    }
    clearAuthState();
  }, [clearAuthState]);

  const updateUser = useCallback(
    (changes: Partial<Pick<SessionUser, "name" | "timezone">>) => {
      setUser((current) => {
        if (!current) {
          return current;
        }
        const next = { ...current, ...changes };
        writeSessionUser(next);
        return next;
      });
    },
    [],
  );

  const value = useMemo(
    () => ({ ready, accessToken, user, signIn, signOut, updateUser }),
    [ready, accessToken, user, signIn, signOut, updateUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
