import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiErrorMessage } from "../auth/formErrors";
import { useAuth } from "../auth/AuthContext";
import { todayCalendarDate } from "../board/dates";
import { useOrg } from "../shell/OrgContext";
import { useProject } from "../shell/ProjectContext";
import { activityFocusTarget, mergeTaskFocusParams } from "./activityFocus";
import { OverviewActivitiesPanel } from "./OverviewActivitiesPanel";
import { OverviewSummaryPanel } from "./OverviewSummaryPanel";
import { fetchOverviewSummary, fetchProjectActivities } from "./overviewApi";
import type { ProjectActivity } from "./overviewApi";

type OverviewTab = "summary" | "activities";

const SEARCH_DEBOUNCE_MS = 300;

function parseTab(value: string | null): OverviewTab {
  if (value === "activities") {
    return "activities";
  }
  return "summary";
}

function railTabClass(active: boolean): string {
  return `block w-full px-3 py-2 text-left text-caption font-medium ${
    active
      ? "bg-brand-50 text-brand-500"
      : "text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900"
  }`;
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(handle);
  }, [value, delayMs]);
  return debounced;
}

/**
 * ProjectLayout outlet is `min-h-0 flex-1 overflow-hidden`. Overview owns
 * the scroll surface (content pane) the same way Team does.
 */
export function ProjectOverviewPage() {
  const { t } = useTranslation("common");
  const { t: tp } = useTranslation("projects");
  const { projectId: pathProjectId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { accessToken, user } = useAuth();
  const { orgId, ready: orgReady } = useOrg();
  const { projectsResolved, projects, projectId, setProjectId } = useProject();
  const timeZone = user?.timezone ?? "UTC";
  const today = todayCalendarDate(timeZone);
  const tab = parseTab(searchParams.get("tab"));
  const [timesheetScope, setTimesheetScope] = useState<"my" | "all">("my");
  const [activitySearch, setActivitySearch] = useState("");
  const [activityFrom, setActivityFrom] = useState("");
  const [activityTo, setActivityTo] = useState("");
  const debouncedSearch = useDebouncedValue(activitySearch, SEARCH_DEBOUNCE_MS);
  const dateRangeValid =
    !activityFrom || !activityTo || activityFrom <= activityTo;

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
    navigate("/projects", { replace: true });
  }, [
    orgReady,
    orgId,
    pathProjectId,
    projectsResolved,
    projects,
    projectId,
    setProjectId,
    navigate,
  ]);

  const summaryQuery = useQuery({
    queryKey: ["overview-summary", orgId, pathProjectId, today],
    queryFn: () => fetchOverviewSummary(accessToken!, orgId!, pathProjectId!, today),
    enabled: Boolean(accessToken && orgId && pathProjectId && tab === "summary"),
  });

  const activitiesQuery = useInfiniteQuery({
    queryKey: [
      "project-activities",
      orgId,
      pathProjectId,
      {
        q: debouncedSearch.trim(),
        from: dateRangeValid ? activityFrom : "",
        to: dateRangeValid ? activityTo : "",
      },
    ],
    queryFn: ({ pageParam }: { pageParam?: string }) =>
      fetchProjectActivities(accessToken!, orgId!, pathProjectId!, {
        limit: 10,
        cursor: pageParam,
        q: debouncedSearch.trim() || undefined,
        from: dateRangeValid && activityFrom ? activityFrom : undefined,
        to: dateRangeValid && activityTo ? activityTo : undefined,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(accessToken && orgId && pathProjectId && tab === "activities"),
  });

  const setTab = (next: OverviewTab) => {
    setSearchParams(next === "summary" ? {} : { tab: next }, { replace: true });
  };

  if (!pathProjectId || !orgReady || !projectsResolved) {
    return (
      <div className="flex h-full min-h-0 items-start overflow-y-auto px-8 py-6">
        <p className="text-body text-neutral-700">{t("loading")}</p>
      </div>
    );
  }

  const activityEntries = activitiesQuery.data?.pages.flatMap((page) => page.activities) ?? [];
  const nextCursor =
    activitiesQuery.data?.pages[activitiesQuery.data.pages.length - 1]?.nextCursor ?? null;

  return (
    <div className="flex h-full min-h-0">
      <nav
        className="w-48 shrink-0 border-r border-neutral-200 bg-white py-3"
        aria-label={tp("tabsNavLabel")}
      >
        <ul className="flex flex-col gap-0.5 px-2">
          {(
            [
              ["summary", "tabs.summary"],
              ["activities", "tabs.activities"],
            ] as const
          ).map(([id, labelKey]) => (
            <li key={id}>
              <button
                type="button"
                className={railTabClass(tab === id)}
                aria-current={tab === id ? "page" : undefined}
                onClick={() => setTab(id)}
              >
                {tp(labelKey)}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <div
        className={`min-h-0 min-w-0 flex-1 overflow-y-auto px-8 ${
          tab === "activities" ? "pb-6 pt-0" : "py-6"
        }`}
      >
        {tab === "summary" ? (
          summaryQuery.isPending ? (
            <p className="text-body text-neutral-700">{t("loading")}</p>
          ) : summaryQuery.isError ? (
            <p className="text-body text-danger" role="alert">
              {apiErrorMessage(t, summaryQuery.error)}
            </p>
          ) : summaryQuery.data ? (
            <OverviewSummaryPanel
              data={summaryQuery.data}
              timesheetScope={
                summaryQuery.data.timesheets.canViewAll ? timesheetScope : "my"
              }
              onTimesheetScopeChange={setTimesheetScope}
            />
          ) : null
        ) : null}

        {tab === "activities" ? (
          <OverviewActivitiesPanel
            entries={activityEntries}
            timeZone={timeZone}
            todayYmd={today}
            search={activitySearch}
            from={activityFrom}
            to={activityTo}
            dateRangeInvalid={!dateRangeValid}
            filterKey={`${debouncedSearch.trim()}|${dateRangeValid ? activityFrom : ""}|${dateRangeValid ? activityTo : ""}`}
            onSearchChange={setActivitySearch}
            onFromChange={setActivityFrom}
            onToChange={setActivityTo}
            onClearFilters={() => {
              setActivitySearch("");
              setActivityFrom("");
              setActivityTo("");
            }}
            onOpenActivity={(entry: ProjectActivity) => {
              if (!entry.taskId) {
                return;
              }
              const focus = activityFocusTarget(entry);
              if (!focus) {
                return;
              }
              setSearchParams(
                (current) => mergeTaskFocusParams(current, entry.taskId!, focus),
                { replace: false },
              );
            }}
            pending={activitiesQuery.isPending}
            error={
              activitiesQuery.isError
                ? apiErrorMessage(t, activitiesQuery.error)
                : undefined
            }
            nextCursor={nextCursor}
            loadingMore={activitiesQuery.isFetchingNextPage}
            onLoadMore={() => {
              void activitiesQuery.fetchNextPage();
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
