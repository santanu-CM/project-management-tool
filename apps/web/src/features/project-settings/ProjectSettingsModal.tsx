import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { apiErrorMessage } from "../auth/formErrors";
import { listOrgMembers, type OrgMember } from "../board/api";
import {
  addProjectMember,
  listProjectMembers,
  removeProjectMember,
  type ProjectMember,
} from "../projects/projectMembersApi";
import { canEditProjectSettings } from "../projects/permissions";
import {
  createProjectCategory,
  createProjectStatus,
  getProject,
  listProjectCategories,
  listProjectStatuses,
  patchProject,
} from "./api";
import { MemberMultiPicker } from "./MemberMultiPicker";
import { TaxonomySinglePicker } from "./TaxonomySinglePicker";

export function ProjectSettingsModal({
  accessToken,
  orgId,
  projectId,
  role,
  onClose,
}: {
  accessToken: string;
  orgId: string;
  projectId: string;
  role: string | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation("projects");
  const { t: tc } = useTranslation("common");
  const queryClient = useQueryClient();
  const canEdit = canEditProjectSettings(role);

  const projectQuery = useQuery({
    queryKey: ["project", orgId, projectId],
    queryFn: () => getProject(accessToken, orgId, projectId),
  });
  const membersQuery = useQuery({
    queryKey: ["project-members", orgId, projectId],
    queryFn: () => listProjectMembers(accessToken, orgId, projectId),
  });
  const orgMembersQuery = useQuery({
    queryKey: ["org-members", orgId],
    queryFn: () => listOrgMembers(accessToken, orgId),
  });
  const categoriesQuery = useQuery({
    queryKey: ["project-categories", orgId],
    queryFn: () => listProjectCategories(accessToken, orgId),
  });
  const statusesQuery = useQuery({
    queryKey: ["project-statuses", orgId],
    queryFn: () => listProjectStatuses(accessToken, orgId),
  });

  const project = projectQuery.data;
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  useEffect(() => {
    if (!project) {
      return;
    }
    setTitle(project.name);
    setDescription(project.description);
    setStartDate(project.startDate ?? "");
    setEndDate(project.endDate ?? "");
  }, [project]);

  const projectMembers = membersQuery.data ?? [];
  const orgMembers = orgMembersQuery.data ?? [];

  const assigneeIds = useMemo(
    () => projectMembers.filter((m) => m.role !== "client").map((m) => m.userId),
    [projectMembers],
  );
  const clientIds = useMemo(
    () => projectMembers.filter((m) => m.role === "client").map((m) => m.userId),
    [projectMembers],
  );

  const internalCandidates = useMemo(
    () => orgMembers.filter((m) => m.role !== "client" && !m.disabledAt),
    [orgMembers],
  );
  const clientCandidates = useMemo(
    () => orgMembers.filter((m) => m.role === "client" && !m.disabledAt),
    [orgMembers],
  );
  const managerCandidates = useMemo(
    () => projectMembers.filter((m) => m.role !== "client"),
    [projectMembers],
  );

  const invalidateProject = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["project", orgId, projectId] }),
      queryClient.invalidateQueries({ queryKey: ["projects"] }),
      queryClient.invalidateQueries({ queryKey: ["project-members", orgId, projectId] }),
    ]);
  };

  const patchMutation = useMutation({
    mutationFn: (body: Parameters<typeof patchProject>[3]) =>
      patchProject(accessToken, orgId, projectId, body),
    onSuccess: async () => {
      await invalidateProject();
    },
  });

  const syncMembers = async (nextIds: string[], current: ProjectMember[], roleFilter: "internal" | "client") => {
    const currentIds = new Set(
      current
        .filter((m) => (roleFilter === "client" ? m.role === "client" : m.role !== "client"))
        .map((m) => m.userId),
    );
    const next = new Set(nextIds);
    const toAdd = [...next].filter((id) => !currentIds.has(id));
    const toRemove = [...currentIds].filter((id) => !next.has(id));
    for (const userId of toAdd) {
      await addProjectMember(accessToken, orgId, projectId, userId);
    }
    for (const userId of toRemove) {
      await removeProjectMember(accessToken, orgId, projectId, userId);
    }
    await queryClient.invalidateQueries({ queryKey: ["project-members", orgId, projectId] });
    await queryClient.invalidateQueries({ queryKey: ["project", orgId, projectId] });
  };

  const saveBasics = () => {
    if (!project || !canEdit || patchMutation.isPending) {
      return;
    }
    const body: Parameters<typeof patchProject>[3] = {};
    if (title.trim() !== project.name) {
      body.name = title.trim();
    }
    if (description !== project.description) {
      body.description = description;
    }
    const nextStart = startDate === "" ? null : startDate;
    const nextEnd = endDate === "" ? null : endDate;
    if (nextStart !== project.startDate) {
      body.startDate = nextStart;
    }
    if (nextEnd !== project.endDate) {
      body.endDate = nextEnd;
    }
    if (Object.keys(body).length === 0) {
      return;
    }
    patchMutation.mutate(body);
  };

  const loading =
    projectQuery.isPending ||
    membersQuery.isPending ||
    orgMembersQuery.isPending ||
    categoriesQuery.isPending ||
    statusesQuery.isPending;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-neutral-900/40 px-4 py-10">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-settings-title"
        className="w-full max-w-3xl border border-neutral-200 bg-white shadow-sm"
      >
        <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-3">
          <h2 id="project-settings-title" className="text-subtitle font-semibold text-neutral-900">
            {t("settings.title")}
          </h2>
          <button
            type="button"
            className="inline-flex h-8 w-8 items-center justify-center text-neutral-500 hover:text-neutral-900"
            aria-label={t("settings.close")}
            onClick={onClose}
          >
            <X size={18} aria-hidden />
          </button>
        </div>

        <div className="space-y-5 px-6 py-5">
          {!canEdit ? (
            <p className="text-caption text-neutral-600">{t("settings.readonlyHint")}</p>
          ) : null}

          {projectQuery.isError ? (
            <p className="text-caption text-danger" role="alert">
              {apiErrorMessage(tc, projectQuery.error)}
            </p>
          ) : null}

          {loading || !project ? (
            <p className="text-body text-neutral-600">{tc("loading")}</p>
          ) : (
            <>
              <label className="block">
                <span className="text-caption text-neutral-600">{t("settings.titleLabel")}</span>
                <input
                  value={title}
                  disabled={!canEdit || patchMutation.isPending}
                  maxLength={120}
                  onChange={(e) => setTitle(e.target.value)}
                  onBlur={saveBasics}
                  className="field mt-1 w-full"
                />
              </label>

              <label className="block">
                <span className="text-caption text-neutral-600">{t("settings.descriptionLabel")}</span>
                <textarea
                  value={description}
                  disabled={!canEdit || patchMutation.isPending}
                  maxLength={4000}
                  rows={3}
                  onChange={(e) => setDescription(e.target.value)}
                  onBlur={saveBasics}
                  className="field mt-1 w-full"
                />
              </label>

              <div className="grid gap-5 sm:grid-cols-2">
                <div>
                  <p className="text-caption text-neutral-600">{t("settings.assigneesLabel")}</p>
                  <p className="mb-1.5 text-caption text-neutral-500">{t("settings.assigneesHint")}</p>
                  <MemberMultiPicker
                    selectedUserIds={assigneeIds}
                    candidates={toOrgMemberShape(internalCandidates, projectMembers)}
                    canWrite={canEdit}
                    pending={false}
                    label={t("settings.assigneesLabel")}
                    onApply={async (ids) => {
                      await syncMembers(ids, projectMembers, "internal");
                    }}
                  />
                </div>

                <div>
                  <p className="text-caption text-neutral-600">{t("settings.clientsLabel")}</p>
                  <p className="mb-1.5 text-caption text-neutral-500">{t("settings.clientsHint")}</p>
                  <MemberMultiPicker
                    selectedUserIds={clientIds}
                    candidates={toOrgMemberShape(clientCandidates, projectMembers)}
                    canWrite={canEdit}
                    pending={false}
                    label={t("settings.clientsLabel")}
                    onApply={async (ids) => {
                      await syncMembers(ids, projectMembers, "client");
                    }}
                  />
                </div>
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                <label className="block">
                  <span className="text-caption text-neutral-600">{t("settings.managerLabel")}</span>
                  <select
                    className="field mt-1 w-full"
                    disabled={!canEdit || patchMutation.isPending || managerCandidates.length === 0}
                    value={project.managerUserId ?? ""}
                    onChange={(e) => {
                      const value = e.target.value;
                      patchMutation.mutate({ managerUserId: value === "" ? null : value });
                    }}
                  >
                    <option value="">{t("settings.managerNone")}</option>
                    {managerCandidates.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                  {managerCandidates.length === 0 ? (
                    <p className="mt-1 text-caption text-neutral-500">{t("settings.managerEmpty")}</p>
                  ) : null}
                </label>

                <div>
                  <p className="mb-1.5 text-caption text-neutral-600">{t("settings.categoryLabel")}</p>
                  <TaxonomySinglePicker
                    selected={
                      project.category
                        ? {
                            id: project.category.id,
                            name: project.category.name,
                            color: project.category.color,
                          }
                        : null
                    }
                    options={(categoriesQuery.data ?? []).map((c) => ({
                      id: c.id,
                      name: c.name,
                      color: c.color,
                    }))}
                    canWrite={canEdit}
                    canCreate={canEdit}
                    pending={patchMutation.isPending}
                    noneLabel={t("settings.categoryNone")}
                    searchPlaceholder={t("settings.categorySearch")}
                    emptyLabel={t("settings.categoryEmpty")}
                    createLabel={(name) => t("settings.categoryCreate", { name })}
                    showColor
                    onSelect={async (id) => {
                      await patchMutation.mutateAsync({ categoryId: id });
                    }}
                    onCreate={async ({ name, color }) => {
                      const created = await createProjectCategory(accessToken, orgId, {
                        name,
                        color,
                      });
                      await queryClient.invalidateQueries({
                        queryKey: ["project-categories", orgId],
                      });
                      return { id: created.id, name: created.name, color: created.color };
                    }}
                  />
                </div>
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                <div>
                  <p className="mb-1.5 text-caption text-neutral-600">{t("settings.statusLabel")}</p>
                  <TaxonomySinglePicker
                    selected={
                      project.status
                        ? { id: project.status.id, name: project.status.name }
                        : null
                    }
                    options={(statusesQuery.data ?? []).map((s) => ({
                      id: s.id,
                      name: s.name,
                    }))}
                    canWrite={canEdit}
                    canCreate={canEdit}
                    pending={patchMutation.isPending}
                    noneLabel={t("settings.statusNone")}
                    searchPlaceholder={t("settings.statusSearch")}
                    emptyLabel={t("settings.statusEmpty")}
                    createLabel={(name) => t("settings.statusCreate", { name })}
                    showColor={false}
                    onSelect={async (id) => {
                      await patchMutation.mutateAsync({ statusId: id });
                    }}
                    onCreate={async ({ name }) => {
                      const created = await createProjectStatus(accessToken, orgId, { name });
                      await queryClient.invalidateQueries({
                        queryKey: ["project-statuses", orgId],
                      });
                      return { id: created.id, name: created.name };
                    }}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="text-caption text-neutral-600">{t("settings.startDateLabel")}</span>
                    <input
                      type="date"
                      value={startDate}
                      disabled={!canEdit || patchMutation.isPending}
                      onChange={(e) => setStartDate(e.target.value)}
                      onBlur={saveBasics}
                      className="field mt-1 w-full"
                    />
                  </label>
                  <label className="block">
                    <span className="text-caption text-neutral-600">{t("settings.endDateLabel")}</span>
                    <input
                      type="date"
                      value={endDate}
                      disabled={!canEdit || patchMutation.isPending}
                      onChange={(e) => setEndDate(e.target.value)}
                      onBlur={saveBasics}
                      className="field mt-1 w-full"
                    />
                  </label>
                </div>
              </div>

              {patchMutation.isError ? (
                <p className="text-caption text-danger" role="alert">
                  {apiErrorMessage(tc, patchMutation.error)}
                </p>
              ) : null}
            </>
          )}
        </div>

        <div className="flex justify-end border-t border-neutral-200 px-6 py-3">
          <button
            type="button"
            className="px-3 py-1.5 text-caption text-neutral-700 hover:text-neutral-900"
            onClick={onClose}
          >
            {t("settings.close")}
          </button>
        </div>
      </div>
    </div>
  );
}

function toOrgMemberShape(candidates: OrgMember[], projectMembers: ProjectMember[]): OrgMember[] {
  const byId = new Map(candidates.map((m) => [m.userId, m]));
  for (const member of projectMembers) {
    if (!byId.has(member.userId)) {
      byId.set(member.userId, {
        orgId: member.orgId,
        userId: member.userId,
        role: member.role,
        email: member.email,
        name: member.name,
      });
    }
  }
  return [...byId.values()];
}

