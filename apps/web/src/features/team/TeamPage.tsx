import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiErrorMessage } from "../auth/formErrors";
import { useAuth } from "../auth/AuthContext";
import { UserAvatar } from "../board/UserAvatar";
import { useOrg } from "../shell/OrgContext";
import {
  TEAM_PAGE_SIZE,
  createOrgInvite,
  downloadOrgMembersExport,
  listOrgInvites,
  listOrgMembers,
  setOrgMemberDisabled,
  type InviteStatus,
  type OrgMember,
  type OrgRole,
} from "./api";
import { canManageTeam, inviteRolesForActor } from "./permissions";

type TeamTab = "members" | "invites" | "invite";
type InviteFilter = "all" | InviteStatus;

const INVITE_FILTERS: InviteFilter[] = ["all", "pending", "accepted", "expired", "revoked"];
const SEARCH_DEBOUNCE_MS = 300;

function formatDateTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(date);
}

function inviteStatusTone(status: string): string {
  switch (status) {
    case "accepted":
      return "bg-success-bg text-success";
    case "pending":
      return "bg-warning-bg text-warning";
    case "expired":
      return "bg-neutral-50 text-neutral-700";
    case "revoked":
      return "bg-danger-bg text-danger";
    default:
      return "bg-neutral-50 text-neutral-700";
  }
}

function isDisabled(member: OrgMember): boolean {
  return Boolean(member.disabledAt);
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(handle);
  }, [value, delayMs]);
  return debounced;
}

function chipClass(active: boolean): string {
  return `px-2.5 py-1 text-caption font-medium ${
    active
      ? "bg-brand-50 text-brand-500"
      : "text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900"
  }`;
}

function railTabClass(active: boolean): string {
  return `block w-full px-3 py-2 text-left text-caption font-medium ${
    active
      ? "bg-brand-50 text-brand-500"
      : "text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900"
  }`;
}

function PageControls({
  offset,
  limit,
  total,
  onPrevious,
  onNext,
  previousLabel,
  nextLabel,
  showingLabel,
}: {
  offset: number;
  limit: number;
  total: number;
  onPrevious: () => void;
  onNext: () => void;
  previousLabel: string;
  nextLabel: string;
  showingLabel: (from: number, to: number, total: number) => string;
}) {
  if (total === 0) {
    return null;
  }
  const from = offset + 1;
  const to = Math.min(offset + limit, total);
  const canPrev = offset > 0;
  const canNext = offset + limit < total;
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-caption text-neutral-600">{showingLabel(from, to, total)}</p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn-quiet border border-neutral-200 px-3 py-1.5 text-caption disabled:opacity-50"
          disabled={!canPrev}
          onClick={onPrevious}
        >
          {previousLabel}
        </button>
        <button
          type="button"
          className="btn-quiet border border-neutral-200 px-3 py-1.5 text-caption disabled:opacity-50"
          disabled={!canNext}
          onClick={onNext}
        >
          {nextLabel}
        </button>
      </div>
    </div>
  );
}

export function TeamPage() {
  const { t } = useTranslation("team");
  const { t: tc } = useTranslation("common");
  const { accessToken, user } = useAuth();
  const { orgId, current: org, ready: orgReady } = useOrg();
  const queryClient = useQueryClient();
  const canManage = canManageTeam(org?.role);
  const roleOptions = inviteRolesForActor(org?.role);
  const timeZone = user?.timezone ?? "UTC";

  const [tab, setTab] = useState<TeamTab>("members");
  const [memberSearch, setMemberSearch] = useState("");
  const [memberOffset, setMemberOffset] = useState(0);
  const [inviteSearch, setInviteSearch] = useState("");
  const [inviteOffset, setInviteOffset] = useState(0);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<OrgRole>("member");
  const [inviteSuccess, setInviteSuccess] = useState(false);
  const [inviteFilter, setInviteFilter] = useState<InviteFilter>("all");
  const [exportError, setExportError] = useState<unknown>(null);
  const [exportPending, setExportPending] = useState(false);

  const debouncedMemberQ = useDebouncedValue(memberSearch, SEARCH_DEBOUNCE_MS);
  const debouncedInviteQ = useDebouncedValue(inviteSearch, SEARCH_DEBOUNCE_MS);

  useEffect(() => {
    setMemberOffset(0);
  }, [debouncedMemberQ, orgId]);

  useEffect(() => {
    setInviteOffset(0);
  }, [debouncedInviteQ, inviteFilter, orgId]);

  const membersQuery = useQuery({
    queryKey: ["org-members", orgId, { limit: TEAM_PAGE_SIZE, offset: memberOffset, q: debouncedMemberQ }],
    queryFn: () =>
      listOrgMembers(accessToken!, orgId!, {
        limit: TEAM_PAGE_SIZE,
        offset: memberOffset,
        q: debouncedMemberQ,
      }),
    enabled: Boolean(accessToken && orgId),
  });

  const invitesQuery = useQuery({
    queryKey: [
      "org-invites",
      orgId,
      {
        limit: TEAM_PAGE_SIZE,
        offset: inviteOffset,
        q: debouncedInviteQ,
        status: inviteFilter === "all" ? undefined : inviteFilter,
      },
    ],
    queryFn: () =>
      listOrgInvites(accessToken!, orgId!, {
        limit: TEAM_PAGE_SIZE,
        offset: inviteOffset,
        q: debouncedInviteQ,
        status: inviteFilter === "all" ? undefined : inviteFilter,
      }),
    enabled: Boolean(accessToken && orgId && canManage && (tab === "invites" || tab === "invite")),
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      createOrgInvite(accessToken!, orgId!, {
        email: email.trim().toLowerCase(),
        role,
      }),
    onSuccess: async () => {
      setEmail("");
      setInviteSuccess(true);
      await queryClient.invalidateQueries({ queryKey: ["org-invites", orgId] });
    },
    onMutate: () => {
      setInviteSuccess(false);
    },
  });

  const disableMutation = useMutation({
    mutationFn: (input: { userId: string; disabled: boolean }) =>
      setOrgMemberDisabled(accessToken!, orgId!, input.userId, input.disabled),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["org-members", orgId] });
    },
  });

  const members = membersQuery.data?.members ?? [];
  const membersPage = membersQuery.data?.page ?? { limit: TEAM_PAGE_SIZE, offset: memberOffset, total: 0 };
  const invites = invitesQuery.data?.invites ?? [];
  const invitesPage = invitesQuery.data?.page ?? { limit: TEAM_PAGE_SIZE, offset: inviteOffset, total: 0 };

  useEffect(() => {
    if (roleOptions.length > 0 && !roleOptions.includes(role)) {
      setRole(roleOptions[0]);
    }
  }, [roleOptions, role]);

  useEffect(() => {
    if (!canManage && tab !== "members") {
      setTab("members");
    }
  }, [canManage, tab]);

  if (!orgReady) {
    return (
      <div className="px-8 py-10">
        <p className="text-body text-neutral-700">{t("loading")}</p>
      </div>
    );
  }

  if (!orgId) {
    return (
      <div className="px-8 py-10">
        <h1 className="text-heading font-semibold text-neutral-900">{t("noOrgTitle")}</h1>
        <p className="mt-2 text-body text-neutral-700">{t("noOrgBody")}</p>
      </div>
    );
  }

  const showingLabel = (from: number, to: number, total: number) =>
    t("paginationShowing", { from, to, total });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b border-neutral-200 px-8 py-6">
        <h1 className="text-heading font-semibold text-neutral-900">{t("title")}</h1>
        <p className="mt-2 text-body text-neutral-700">{t("subtitle")}</p>
      </header>

      <div className="flex min-h-0 flex-1">
        {canManage ? (
          <nav
            className="w-48 shrink-0 border-r border-neutral-200 bg-white py-3"
            aria-label={t("tabsNavLabel")}
          >
            <ul className="flex flex-col gap-0.5 px-2">
              {(
                [
                  ["members", t("tabs.members")],
                  ["invites", t("tabs.invites")],
                  ["invite", t("tabs.invite")],
                ] as const
              ).map(([id, label]) => (
                <li key={id}>
                  <button
                    type="button"
                    className={railTabClass(tab === id)}
                    aria-current={tab === id ? "page" : undefined}
                    onClick={() => setTab(id)}
                  >
                    {label}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-8 py-6">
          {tab === "members" ? (
            <section>
              <div className="flex flex-wrap items-center gap-3">
                <label className="w-full max-w-sm sm:w-72">
                  <span className="sr-only">{t("membersSearch")}</span>
                  <input
                    value={memberSearch}
                    onChange={(event) => setMemberSearch(event.target.value)}
                    placeholder={t("membersSearch")}
                    className="field w-full"
                  />
                </label>
                {canManage ? (
                  <button
                    type="button"
                    className="btn-quiet border border-neutral-200 px-3 py-1.5 text-caption"
                    disabled={exportPending || membersPage.total === 0}
                    onClick={() => {
                      setExportError(null);
                      setExportPending(true);
                      void downloadOrgMembersExport(
                        accessToken!,
                        orgId,
                        debouncedMemberQ,
                        `${org?.slug ?? "org"}-members.csv`,
                      )
                        .catch((error) => setExportError(error))
                        .finally(() => setExportPending(false));
                    }}
                  >
                    {t("exportCsv")}
                  </button>
                ) : null}
              </div>

              {membersQuery.isPending ? (
                <p className="mt-4 text-body text-neutral-700">{t("loading")}</p>
              ) : membersQuery.isError ? (
                <p className="mt-4 text-body text-danger" role="alert">
                  {apiErrorMessage(tc, membersQuery.error)}
                </p>
              ) : membersPage.total === 0 ? (
                <p className="mt-4 text-body text-neutral-700">
                  {debouncedMemberQ.trim() ? t("membersNoMatches") : t("membersEmpty")}
                </p>
              ) : (
                <>
                  <div className="mt-4 overflow-x-auto border border-neutral-200">
                    <table className="w-full min-w-[32rem] text-left text-body">
                      <thead className="border-b border-neutral-200 bg-neutral-50 text-caption text-neutral-600">
                        <tr>
                          <th className="px-3 py-2 font-medium">{t("columns.name")}</th>
                          <th className="px-3 py-2 font-medium">{t("columns.email")}</th>
                          <th className="px-3 py-2 font-medium">{t("columns.role")}</th>
                          <th className="px-3 py-2 font-medium">{t("columns.status")}</th>
                          {canManage ? (
                            <th className="px-3 py-2 font-medium">{t("columns.actions")}</th>
                          ) : null}
                        </tr>
                      </thead>
                      <tbody>
                        {members.map((member) => {
                          const disabled = isDisabled(member);
                          const isSelf = member.userId === user?.id;
                          return (
                            <tr
                              key={member.userId}
                              className={`border-b border-neutral-200 last:border-b-0 even:bg-neutral-50 hover:bg-brand-50 ${
                                disabled ? "text-neutral-500" : ""
                              }`}
                            >
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-2">
                                  <UserAvatar
                                    person={{ userId: member.userId, name: member.name }}
                                    size="md"
                                  />
                                  <span
                                    className={`font-medium ${disabled ? "text-neutral-500" : "text-neutral-900"}`}
                                  >
                                    {member.name}
                                  </span>
                                </div>
                              </td>
                              <td className="px-3 py-2">{member.email}</td>
                              <td className="px-3 py-2">
                                {t(`roles.${member.role}`, { defaultValue: member.role })}
                              </td>
                              <td className="px-3 py-2">
                                <span
                                  className={`inline-block px-1.5 py-0.5 text-caption font-medium ${
                                    disabled
                                      ? "bg-danger-bg text-danger"
                                      : "bg-success-bg text-success"
                                  }`}
                                >
                                  {disabled ? t("memberStatus.disabled") : t("memberStatus.active")}
                                </span>
                              </td>
                              {canManage ? (
                                <td className="px-3 py-2">
                                  {isSelf ? (
                                    <span className="text-caption text-neutral-500">—</span>
                                  ) : (
                                    <button
                                      type="button"
                                      className={`text-caption font-medium hover:underline disabled:opacity-50 ${
                                        disabled ? "text-brand-500" : "text-danger"
                                      }`}
                                      disabled={disableMutation.isPending}
                                      onClick={() => {
                                        const confirmKey = disabled
                                          ? "reactivateConfirm"
                                          : "deactivateConfirm";
                                        if (!window.confirm(t(confirmKey, { name: member.name }))) {
                                          return;
                                        }
                                        disableMutation.mutate({
                                          userId: member.userId,
                                          disabled: !disabled,
                                        });
                                      }}
                                    >
                                      {disabled ? t("reactivate") : t("deactivate")}
                                    </button>
                                  )}
                                </td>
                              ) : null}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <PageControls
                    offset={membersPage.offset}
                    limit={membersPage.limit}
                    total={membersPage.total}
                    previousLabel={t("paginationPrevious")}
                    nextLabel={t("paginationNext")}
                    showingLabel={showingLabel}
                    onPrevious={() => setMemberOffset(Math.max(0, memberOffset - TEAM_PAGE_SIZE))}
                    onNext={() => setMemberOffset(memberOffset + TEAM_PAGE_SIZE)}
                  />
                </>
              )}
              {disableMutation.isError ? (
                <p className="mt-2 text-caption text-danger" role="alert">
                  {apiErrorMessage(tc, disableMutation.error)}
                </p>
              ) : null}
              {exportError ? (
                <p className="mt-2 text-caption text-danger" role="alert">
                  {apiErrorMessage(tc, exportError)}
                </p>
              ) : null}
            </section>
          ) : null}

          {tab === "invite" && canManage ? (
            <section className="section-well max-w-lg p-4">
              <h2 className="text-subtitle font-medium text-neutral-900">{t("inviteFormTitle")}</h2>
              <p className="mt-1 text-caption text-neutral-600">{t("inviteHint")}</p>
              <form
                className="mt-4 space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!email.trim() || inviteMutation.isPending || roleOptions.length === 0) {
                    return;
                  }
                  inviteMutation.mutate();
                }}
              >
                <label className="block">
                  <span className="text-caption text-neutral-600">{t("inviteEmail")}</span>
                  <input
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    required
                    autoComplete="email"
                    className="field mt-1 w-full"
                  />
                </label>
                <label className="block">
                  <span className="text-caption text-neutral-600">{t("inviteRole")}</span>
                  <select
                    value={role}
                    onChange={(event) => setRole(event.target.value as OrgRole)}
                    className="field mt-1 w-full"
                  >
                    {roleOptions.map((option) => (
                      <option key={option} value={option}>
                        {t(`roles.${option}`)}
                      </option>
                    ))}
                  </select>
                </label>
                {inviteSuccess ? (
                  <p className="text-caption text-success" role="status">
                    {t("inviteSuccess")}
                  </p>
                ) : null}
                {inviteMutation.isError ? (
                  <p className="text-caption text-danger" role="alert">
                    {apiErrorMessage(tc, inviteMutation.error)}
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={inviteMutation.isPending || !email.trim()}
                  className="btn-primary px-3 py-1.5 text-caption"
                >
                  {t("inviteSubmit")}
                </button>
              </form>
            </section>
          ) : null}

          {tab === "invites" && canManage ? (
            <section>
              <div className="flex flex-wrap items-center gap-3">
                <label className="w-full max-w-sm sm:w-72">
                  <span className="sr-only">{t("invitesSearch")}</span>
                  <input
                    value={inviteSearch}
                    onChange={(event) => setInviteSearch(event.target.value)}
                    placeholder={t("invitesSearch")}
                    className="field w-full"
                  />
                </label>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-1 border-b border-neutral-200 pb-2">
                {INVITE_FILTERS.map((filter) => (
                  <button
                    key={filter}
                    type="button"
                    className={chipClass(inviteFilter === filter)}
                    onClick={() => setInviteFilter(filter)}
                  >
                    {t(`inviteFilters.${filter}`)}
                  </button>
                ))}
              </div>

              {invitesQuery.isPending ? (
                <p className="mt-3 text-body text-neutral-700">{t("loading")}</p>
              ) : invitesQuery.isError ? (
                <p className="mt-3 text-body text-danger" role="alert">
                  {apiErrorMessage(tc, invitesQuery.error)}
                </p>
              ) : invitesPage.total === 0 ? (
                <p className="mt-3 text-body text-neutral-700">
                  {debouncedInviteQ.trim() || inviteFilter !== "all"
                    ? t("invitesEmpty")
                    : t("invitesEmptyAll")}
                </p>
              ) : (
                <>
                  <div className="mt-3 overflow-x-auto border border-neutral-200">
                    <table className="w-full min-w-[40rem] text-left text-body">
                      <thead className="border-b border-neutral-200 bg-neutral-50 text-caption text-neutral-600">
                        <tr>
                          <th className="px-3 py-2 font-medium">{t("columns.email")}</th>
                          <th className="px-3 py-2 font-medium">{t("columns.role")}</th>
                          <th className="px-3 py-2 font-medium">{t("columns.status")}</th>
                          <th className="px-3 py-2 font-medium">{t("columns.invitedBy")}</th>
                          <th className="px-3 py-2 font-medium">{t("columns.sent")}</th>
                          <th className="px-3 py-2 font-medium">{t("columns.expires")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {invites.map((invite) => (
                          <tr
                            key={invite.id}
                            className="border-b border-neutral-200 last:border-b-0 even:bg-neutral-50 hover:bg-brand-50"
                          >
                            <td className="px-3 py-2 font-medium text-neutral-900">{invite.email}</td>
                            <td className="px-3 py-2 text-neutral-700">{t(`roles.${invite.role}`)}</td>
                            <td className="px-3 py-2">
                              <span
                                className={`inline-block px-1.5 py-0.5 text-caption font-medium ${inviteStatusTone(invite.status)}`}
                              >
                                {t(`inviteStatus.${invite.status}`, { defaultValue: invite.status })}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-neutral-700">{invite.invitedByName}</td>
                            <td className="px-3 py-2 text-neutral-700">
                              {formatDateTime(invite.createdAt, timeZone)}
                            </td>
                            <td className="px-3 py-2 text-neutral-700">
                              {formatDateTime(invite.expiresAt, timeZone)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <PageControls
                    offset={invitesPage.offset}
                    limit={invitesPage.limit}
                    total={invitesPage.total}
                    previousLabel={t("paginationPrevious")}
                    nextLabel={t("paginationNext")}
                    showingLabel={showingLabel}
                    onPrevious={() => setInviteOffset(Math.max(0, inviteOffset - TEAM_PAGE_SIZE))}
                    onNext={() => setInviteOffset(inviteOffset + TEAM_PAGE_SIZE)}
                  />
                </>
              )}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
