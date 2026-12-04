import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { apiErrorMessage } from "../auth/formErrors";
import { useAuth } from "../auth/AuthContext";
import { canWriteTasks } from "../board/permissions";
import { useOrg } from "../shell/OrgContext";
import { useProject } from "../shell/ProjectContext";
import { GanttView } from "./GanttView";
import { useGantt } from "./useGantt";

export function GanttPage() {
  const { t } = useTranslation("board");
  const { t: tc } = useTranslation("common");
  const { projectId: pathProjectId } = useParams();
  const navigate = useNavigate();
  const [, setSearchParams] = useSearchParams();
  const { accessToken } = useAuth();
  const { orgId, current: org, ready: orgReady } = useOrg();
  const { projectsResolved, projects, projectId, setProjectId } = useProject();
  const readonly = !canWriteTasks(org?.role);
  const [banner, setBanner] = useState<string | null>(null);

  const { ganttQuery, rescheduleMutation, createDepMutation, deleteDepMutation, invalidate } =
    useGantt(accessToken, orgId, pathProjectId ?? null);

  useEffect(() => {
    if (!orgReady || !projectsResolved || !pathProjectId) {
      return;
    }
    if (!orgId) {
      navigate("/", { replace: true });
      return;
    }
    if (projects.some((project) => project.id === pathProjectId)) {
      if (projectId !== pathProjectId) {
        setProjectId(pathProjectId);
      }
      return;
    }
    if (projectId) {
      navigate(`/projects/${projectId}/gantt`, { replace: true });
      return;
    }
    navigate("/projects", { replace: true });
  }, [orgReady, orgId, pathProjectId, projectsResolved, projects, projectId, setProjectId, navigate]);

  if (!pathProjectId) {
    return (
      <div className="px-8 py-10">
        <h1 className="text-heading font-semibold text-neutral-900">{t("noProjectTitle")}</h1>
        <p className="mt-2 text-body text-neutral-700">{t("noProjectBody")}</p>
      </div>
    );
  }

  if (ganttQuery.isPending) {
    return (
      <div className="px-8 py-10">
        <p className="text-body text-neutral-700">{t("gantt.loading")}</p>
      </div>
    );
  }

  if (ganttQuery.isError || !ganttQuery.data) {
    return (
      <div className="px-8 py-10">
        <p className="text-body text-danger" role="alert">
          {ganttQuery.error ? apiErrorMessage(tc, ganttQuery.error) : t("gantt.loadError")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col px-4 py-4">
      <div className="mb-3 shrink-0">
        <h1 className="text-heading font-semibold text-neutral-900">{t("gantt.title")}</h1>
        <p className="mt-1 text-body text-neutral-600">
          {readonly ? t("gantt.readonlyHint") : t("gantt.editHint")}
        </p>
      </div>
      {banner ? (
        <p
          className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-body text-red-800"
          role="alert"
        >
          {banner}
        </p>
      ) : null}
      <GanttView
        data={ganttQuery.data}
        readonly={readonly}
        onOpenTask={(taskId) => {
          setSearchParams(
            (current) => {
              const next = new URLSearchParams(current);
              next.set("task", taskId);
              next.delete("subtask");
              return next;
            },
            { replace: false },
          );
        }}
        onReschedule={async (input) => {
          setBanner(null);
          await rescheduleMutation.mutateAsync(input);
        }}
        onCreateLink={async (input) => {
          setBanner(null);
          await createDepMutation.mutateAsync(input);
        }}
        onDeleteLink={async (dependencyId) => {
          setBanner(null);
          await deleteDepMutation.mutateAsync(dependencyId);
        }}
        onError={(message) => {
          setBanner(message);
          void invalidate();
        }}
      />
    </div>
  );
}
