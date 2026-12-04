import { Navigate, useParams, useSearchParams } from "react-router-dom";

/** Preserve query string (e.g. ?task=) when rewriting legacy board/table URLs. */
export function LegacyProjectRedirect({ view }: { view: "board" | "table" }) {
  const { projectId } = useParams();
  const [searchParams] = useSearchParams();
  const search = searchParams.toString();
  const to = `/projects/${projectId}/tasks/${view}${search ? `?${search}` : ""}`;
  return <Navigate to={to} replace />;
}
