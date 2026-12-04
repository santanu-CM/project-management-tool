import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { clearProjectId, readProjectId, writeProjectId } from "../../lib/sessionStorage";
import { useAuth } from "../auth/AuthContext";
import { useOrg } from "./OrgContext";
import { listOrgProjects, type Project } from "./api";

type ProjectContextValue = {
  ready: boolean;
  projectsResolved: boolean;
  projects: Project[];
  projectId: string | null;
  current: Project | null;
  setProjectId: (projectId: string) => void;
};

const ProjectContext = createContext<ProjectContextValue | null>(null);

function pickProjectId(projects: Project[], stored: string | null): string | null {
  if (stored && projects.some((project) => project.id === stored)) {
    return stored;
  }
  if (projects.length === 1) {
    return projects[0].id;
  }
  return projects[0]?.id ?? null;
}

export function ProjectProvider({ children }: { children: ReactNode }) {
  const { accessToken, user } = useAuth();
  const { orgId } = useOrg();
  const query = useQuery({
    queryKey: ["projects", user?.id, orgId],
    queryFn: () => listOrgProjects(accessToken!, orgId!),
    enabled: Boolean(accessToken && orgId),
  });
  const projects = query.data ?? [];
  const [projectId, setProjectIdState] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId) {
      setProjectIdState(null);
      clearProjectId();
      return;
    }
    if (!query.data) {
      return;
    }
    const next = pickProjectId(query.data, readProjectId());
    setProjectIdState(next);
    if (next) {
      writeProjectId(next);
    } else {
      clearProjectId();
    }
  }, [orgId, query.data]);

  const setProjectId = useCallback((next: string) => {
    writeProjectId(next);
    setProjectIdState(next);
  }, []);

  const current = useMemo(
    () => projects.find((project) => project.id === projectId) ?? null,
    [projects, projectId],
  );

  const value = useMemo(
    () => ({
      ready: !orgId || query.isSuccess || query.isError,
      projectsResolved: Boolean(orgId) && (query.isSuccess || query.isError),
      projects,
      projectId,
      current,
      setProjectId,
    }),
    [orgId, query.isSuccess, query.isError, projects, projectId, current, setProjectId],
  );

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

export function useProject(): ProjectContextValue {
  const ctx = useContext(ProjectContext);
  if (!ctx) {
    throw new Error("useProject must be used within ProjectProvider");
  }
  return ctx;
}
