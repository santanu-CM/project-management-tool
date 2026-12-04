import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { apiErrorMessage } from "../auth/formErrors";
import { useAuth } from "../auth/AuthContext";
import { createProject } from "../shell/api";
import { useOrg } from "../shell/OrgContext";
import { useProject } from "../shell/ProjectContext";
import { canCreateProjects } from "./permissions";

export function ProjectsPage() {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const { accessToken } = useAuth();
  const { orgId, current: org } = useOrg();
  const { projects, projectsResolved, setProjectId } = useProject();
  const queryClient = useQueryClient();
  const canCreate = canCreateProjects(org?.role);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  const createMutation = useMutation({
    mutationFn: () =>
      createProject(accessToken!, orgId!, {
        name: name.trim(),
        description: description.trim() || undefined,
      }),
    onSuccess: async (project) => {
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
      setProjectId(project.id);
      setCreating(false);
      setName("");
      setDescription("");
      navigate(`/projects/${project.id}/tasks/board`);
    },
  });

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = [...projects].sort((a, b) => a.name.localeCompare(b.name));
    if (!needle) {
      return list;
    }
    return list.filter(
      (project) =>
        project.name.toLowerCase().includes(needle) ||
        project.description.toLowerCase().includes(needle),
    );
  }, [projects, query]);

  return (
    <div className="mx-auto max-w-3xl px-8 py-10">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-heading font-semibold text-neutral-900">{t("projectsTitle")}</h1>
        {canCreate ? (
          <button
            type="button"
            className="btn-primary px-3 py-1.5 text-caption"
            onClick={() => {
              setCreating(true);
              createMutation.reset();
            }}
          >
            {t("projectsCreate")}
          </button>
        ) : null}
      </div>

      <label className="mt-6 block">
        <span className="sr-only">{t("projectsSearch")}</span>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("projectsSearch")}
          className="field w-full"
        />
      </label>

      {creating && canCreate ? (
        <form
          className="mt-6 space-y-3 border border-neutral-200 bg-neutral-50 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim() || createMutation.isPending) {
              return;
            }
            createMutation.mutate();
          }}
        >
          <h2 className="text-subtitle font-medium text-neutral-900">{t("projectsCreateTitle")}</h2>
          <label className="block">
            <span className="text-caption text-neutral-600">{t("projectsName")}</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={120}
              required
              autoFocus
              className="field mt-1 w-full"
            />
          </label>
          <label className="block">
            <span className="text-caption text-neutral-600">{t("projectsDescription")}</span>
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={4000}
              rows={3}
              className="field mt-1 w-full"
            />
          </label>
          {createMutation.isError ? (
            <p className="text-caption text-danger" role="alert">
              {apiErrorMessage(t, createMutation.error)}
            </p>
          ) : null}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={createMutation.isPending || !name.trim()}
              className="btn-primary px-3 py-1.5 text-caption"
            >
              {t("projectsCreateSubmit")}
            </button>
            <button
              type="button"
              className="btn-quiet px-3 py-1.5 text-caption"
              disabled={createMutation.isPending}
              onClick={() => {
                setCreating(false);
                setName("");
                setDescription("");
                createMutation.reset();
              }}
            >
              {t("projectsCreateCancel")}
            </button>
          </div>
        </form>
      ) : null}

      {!projectsResolved ? (
        <p className="mt-8 text-body text-neutral-600">{t("loading")}</p>
      ) : filtered.length === 0 ? (
        <p className="mt-8 text-body text-neutral-600">
          {projects.length === 0 ? t("projectsEmpty") : t("projectsNoMatches")}
        </p>
      ) : (
        <ul className="mt-6 divide-y divide-neutral-200 border border-neutral-200">
          {filtered.map((project) => (
            <li key={project.id}>
              <Link
                to={`/projects/${project.id}/tasks/board`}
                className="block px-4 py-3 hover:bg-neutral-50"
                onClick={() => setProjectId(project.id)}
              >
                <span className="text-body font-medium text-neutral-900">{project.name}</span>
                {project.description ? (
                  <span className="mt-0.5 block truncate text-caption text-neutral-600">
                    {project.description}
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
