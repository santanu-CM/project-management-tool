import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "./AuthContext";

export function ProtectedRoute() {
  const { ready, accessToken } = useAuth();
  const location = useLocation();
  const { t } = useTranslation("common");

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center text-body text-neutral-500">
        {t("loading")}
      </div>
    );
  }

  if (!accessToken) {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}${location.hash}` }} />;
  }

  return <Outlet />;
}

/**
 * Where to send a user once they are signed in: the in-app page that bounced
 * them to /login (set by ProtectedRoute), otherwise Home. Only same-app
 * relative paths are accepted.
 */
export function returnPathFromState(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === "string" && from.startsWith("/") && !from.startsWith("//") ? from : "/";
}

export function GuestRoute() {
  const { ready, accessToken } = useAuth();
  const location = useLocation();
  const { t } = useTranslation("common");

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center text-body text-neutral-500">
        {t("loading")}
      </div>
    );
  }

  if (accessToken) {
    // This runs as soon as sign-in sets the token, before the login page's own
    // navigate - so the return path has to be honoured here too.
    return <Navigate to={returnPathFromState(location.state)} replace />;
  }

  return <Outlet />;
}
