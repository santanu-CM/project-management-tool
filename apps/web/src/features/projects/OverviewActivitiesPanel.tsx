import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight } from "lucide-react";
import { formatDueDate } from "../board/dates";
import { UserAvatar } from "../board/UserAvatar";
import { formatInstant } from "../task-detail/files";
import { groupActivitiesByDay } from "./activityDateGroups";
import type { ProjectActivity } from "./overviewApi";

type Change = { field?: string; from?: unknown; to?: unknown };

type BadgeTone = {
  labelKey: string;
  className: string;
};

function badgeForAction(action: string, metadata: Record<string, unknown>): BadgeTone {
  if (action === "task.moved") {
    const toName = String(metadata.toName ?? "").toLowerCase();
    if (toName.includes("done") || toName.includes("complete")) {
      return {
        labelKey: "activities.badge.completed",
        className: "bg-emerald-50 text-emerald-700",
      };
    }
    return {
      labelKey: "activities.badge.moved",
      className: "bg-teal-50 text-teal-700",
    };
  }

  const map: Record<string, BadgeTone> = {
    "task.created": {
      labelKey: "activities.badge.created",
      className: "bg-emerald-50 text-emerald-700",
    },
    "task.updated": {
      labelKey: "activities.badge.updated",
      className: "bg-amber-50 text-amber-800",
    },
    "task.deleted": {
      labelKey: "activities.badge.deleted",
      className: "bg-red-50 text-red-700",
    },
    "comment.created": {
      labelKey: "activities.badge.commented",
      className: "bg-sky-50 text-sky-700",
    },
    "comment.updated": {
      labelKey: "activities.badge.commentEdited",
      className: "bg-sky-50 text-sky-700",
    },
    "comment.deleted": {
      labelKey: "activities.badge.commentRemoved",
      className: "bg-red-50 text-red-700",
    },
    "attachment.created": {
      labelKey: "activities.badge.uploaded",
      className: "bg-violet-50 text-violet-700",
    },
    "attachment.deleted": {
      labelKey: "activities.badge.fileRemoved",
      className: "bg-violet-50 text-violet-700",
    },
    "time_entry.created": {
      labelKey: "activities.badge.timeLogged",
      className: "bg-cyan-50 text-cyan-800",
    },
    "time_entry.deleted": {
      labelKey: "activities.badge.timeRemoved",
      className: "bg-cyan-50 text-cyan-800",
    },
    "dependency.created": {
      labelKey: "activities.badge.dependencyAdded",
      className: "bg-indigo-50 text-indigo-700",
    },
    "dependency.deleted": {
      labelKey: "activities.badge.dependencyRemoved",
      className: "bg-indigo-50 text-indigo-700",
    },
  };

  if (action.startsWith("proof_annotation.")) {
    return { labelKey: "activities.badge.proofed", className: "bg-violet-50 text-violet-700" };
  }

  return (
    map[action] ?? {
      labelKey: "activities.badge.updated",
      className: "bg-neutral-100 text-neutral-700",
    }
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asChanges(value: unknown): Change[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((row) => row && typeof row === "object") as Change[];
}

function asText(value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).join(", ") || "—";
  }
  return String(value);
}

function activityLines(
  entry: ProjectActivity,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string[] {
  const meta = asRecord(entry.metadata);
  if (entry.action === "task.created") {
    return [meta.parentTaskId ? t("activities.createdSubtask") : t("activities.createdTask")];
  }
  if (entry.action === "task.updated") {
    const lines = asChanges(meta.changes).map((change) => {
      if (change.field === "description") {
        return t("activities.changedDescription");
      }
      if (change.field === "title") {
        return t("activities.changedTitle", { from: asText(change.from), to: asText(change.to) });
      }
      if (change.field === "priority") {
        return t("activities.changedPriority", {
          from: asText(change.from),
          to: asText(change.to),
        });
      }
      if (change.field === "dueDate") {
        return t("activities.changedDueDate", {
          from: asText(change.from),
          to: asText(change.to),
        });
      }
      return t("activities.changedField", { field: asText(change.field) });
    });
    return lines.length > 0 ? lines : [t("activities.updatedTask")];
  }
  if (entry.action === "task.moved") {
    return [
      t("activities.movedTask", { from: asText(meta.fromName), to: asText(meta.toName) }),
    ];
  }
  if (entry.action === "task.deleted") {
    return [t("activities.deletedTask")];
  }
  if (entry.action === "comment.created") {
    return [t("activities.commentAdded")];
  }
  if (entry.action === "comment.updated") {
    return [t("activities.commentEdited")];
  }
  if (entry.action === "comment.deleted") {
    return [t("activities.commentDeleted")];
  }
  if (entry.action === "attachment.created") {
    return [t("activities.attachmentAdded", { filename: asText(meta.filename) })];
  }
  if (entry.action === "attachment.deleted") {
    return [t("activities.attachmentDeleted", { filename: asText(meta.filename) })];
  }
  if (entry.action === "time_entry.created") {
    return [t("activities.timeAdded")];
  }
  if (entry.action === "time_entry.deleted") {
    return [t("activities.timeDeleted")];
  }
  if (entry.action === "dependency.created") {
    return [t("activities.dependencyAdded")];
  }
  if (entry.action === "dependency.deleted") {
    return [t("activities.dependencyRemoved")];
  }
  if (entry.action.startsWith("proof_annotation.")) {
    const values = { number: asText(meta.number), filename: asText(meta.filename) };
    if (entry.action === "proof_annotation.created") {
      return [t("activities.proofAnnotationAdded", values)];
    }
    if (entry.action === "proof_annotation.updated") {
      return [t("activities.proofAnnotationEdited", values)];
    }
    if (entry.action === "proof_annotation.resolved") {
      return [
        meta.resolved === false
          ? t("activities.proofAnnotationReopened", values)
          : t("activities.proofAnnotationResolved", values),
      ];
    }
    if (entry.action === "proof_annotation.deleted") {
      return [t("activities.proofAnnotationDeleted", values)];
    }
  }
  return [t("activities.unknownAction")];
}

function ActivityRow({
  entry,
  timeZone,
  isLastInGroup,
  onOpen,
}: {
  entry: ProjectActivity;
  timeZone: string;
  isLastInGroup: boolean;
  onOpen?: (entry: ProjectActivity) => void;
}) {
  const { t } = useTranslation("projects");
  const meta = asRecord(entry.metadata);
  const badge = badgeForAction(entry.action, meta);
  const actorName = entry.actorName ?? entry.actorEmail ?? t("activities.unknownActor");
  const taskLabel =
    entry.taskNumber != null
      ? `#${entry.taskNumber} ${entry.taskTitle ?? ""}`.trim()
      : (entry.taskTitle ?? t("activities.unknownTask"));
  const clickable = Boolean(entry.taskId && onOpen);

  const body = (
    <>
      <div className="relative z-10 shrink-0 pt-0.5">
        <UserAvatar
          person={{
            userId: entry.actorUserId ?? entry.id,
            name: entry.actorName ?? "",
          }}
          size="lg"
        />
      </div>
      <div className={`min-w-0 flex-1 ${isLastInGroup ? "" : "border-b border-neutral-100 pb-8"}`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="text-body font-semibold text-neutral-900">{actorName}</p>
          <span
            className={`inline-flex items-center rounded px-2 py-0.5 text-caption font-medium ${badge.className}`}
          >
            {t(badge.labelKey)}
          </span>
          <time className="ml-auto text-caption text-neutral-500">
            {formatInstant(entry.createdAt, timeZone)}
          </time>
        </div>
        <p className="mt-2 text-caption font-medium text-neutral-600">{taskLabel}</p>
        <ul className="mt-1.5 space-y-1">
          {activityLines(entry, t).map((line) => (
            <li key={line} className="text-body text-neutral-800">
              {line}
            </li>
          ))}
        </ul>
      </div>
    </>
  );

  return (
    <li className="relative flex gap-4 pb-8 last:pb-0">
      {!isLastInGroup ? (
        <span
          className="absolute top-9 bottom-0 left-[1.125rem] w-px border-l border-dotted border-neutral-300"
          aria-hidden
        />
      ) : null}
      {clickable ? (
        <button
          type="button"
          className="relative flex min-w-0 flex-1 gap-4 rounded-sm text-left outline-none hover:bg-neutral-50/80 focus-visible:ring-2 focus-visible:ring-brand-500"
          onClick={() => onOpen?.(entry)}
          aria-label={t("activities.openTaskAria")}
        >
          {body}
        </button>
      ) : (
        <div className="relative flex min-w-0 flex-1 gap-4">{body}</div>
      )}
    </li>
  );
}

export function OverviewActivitiesPanel({
  entries,
  timeZone,
  todayYmd,
  search,
  from,
  to,
  dateRangeInvalid,
  filterKey,
  onSearchChange,
  onFromChange,
  onToChange,
  onClearFilters,
  onOpenActivity,
  pending,
  error,
  nextCursor,
  loadingMore,
  onLoadMore,
}: {
  entries: ProjectActivity[];
  timeZone: string;
  todayYmd: string;
  search: string;
  from: string;
  to: string;
  dateRangeInvalid: boolean;
  filterKey: string;
  onSearchChange: (value: string) => void;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  onClearFilters?: () => void;
  onOpenActivity?: (entry: ProjectActivity) => void;
  pending: boolean;
  error?: string;
  nextCursor: string | null;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useTranslation("projects");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setCollapsed(new Set());
  }, [filterKey]);

  const groups = useMemo(
    () => groupActivitiesByDay(entries, timeZone, todayYmd),
    [entries, timeZone, todayYmd],
  );

  const filtersActive = Boolean(search || from || to);

  const toggleGroup = (dayKey: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(dayKey)) {
        next.delete(dayKey);
      } else {
        next.add(dayKey);
      }
      return next;
    });
  };

  return (
    <div>
      <div className="sticky top-0 z-20 -mx-8 space-y-2 border-b border-neutral-200 bg-white px-8 pb-4 pt-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-[14rem] flex-1">
            <span className="text-caption text-neutral-600">{t("activities.searchLabel")}</span>
            <input
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={t("activities.searchPlaceholder")}
              className="field mt-1 w-full"
            />
          </label>
          <label>
            <span className="text-caption text-neutral-600">{t("activities.fromLabel")}</span>
            <input
              type="date"
              value={from}
              onChange={(event) => onFromChange(event.target.value)}
              className="field mt-1 w-full"
            />
          </label>
          <label>
            <span className="text-caption text-neutral-600">{t("activities.toLabel")}</span>
            <input
              type="date"
              value={to}
              onChange={(event) => onToChange(event.target.value)}
              className="field mt-1 w-full"
            />
          </label>
          {filtersActive && onClearFilters ? (
            <button
              type="button"
              className="mb-0.5 text-caption font-medium text-brand-500 hover:text-brand-600"
              onClick={onClearFilters}
            >
              {t("activities.clearFilters")}
            </button>
          ) : null}
        </div>
        {dateRangeInvalid ? (
          <p className="text-caption text-danger" role="alert">
            {t("activities.dateRangeInvalid")}
          </p>
        ) : null}
      </div>

      <div className="space-y-6 pt-6">
        {pending && entries.length === 0 ? (
          <p className="text-body text-neutral-700">{t("activities.loading")}</p>
        ) : null}
        {error ? (
          <p className="text-body text-danger" role="alert">
            {error}
          </p>
        ) : null}
        {!pending && !error && entries.length === 0 ? (
          <p className="text-body text-neutral-700">{t("activities.empty")}</p>
        ) : null}

        {groups.length > 0 ? (
          <div className="space-y-6">
            {groups.map((group) => {
              const open = !collapsed.has(group.dayKey);
              const label =
                group.kind === "today"
                  ? t("activities.groupToday")
                  : group.kind === "yesterday"
                    ? t("activities.groupYesterday")
                    : (formatDueDate(group.dayKey, timeZone) ?? group.dayKey);
              return (
                <section key={group.dayKey}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 text-left"
                    onClick={() => toggleGroup(group.dayKey)}
                    aria-expanded={open}
                  >
                    {open ? (
                      <ChevronDown size={16} className="text-neutral-500" aria-hidden />
                    ) : (
                      <ChevronRight size={16} className="text-neutral-500" aria-hidden />
                    )}
                    <h3 className="text-subtitle font-medium text-neutral-900">{label}</h3>
                    <span className="text-caption text-neutral-500">
                      {t("activities.groupCount", { count: group.entries.length })}
                    </span>
                  </button>
                  {open ? (
                    <ol className="relative mt-4">
                      {group.entries.map((entry, index) => (
                      <ActivityRow
                        key={entry.id}
                        entry={entry}
                        timeZone={timeZone}
                        isLastInGroup={index === group.entries.length - 1}
                        onOpen={onOpenActivity}
                      />
                      ))}
                    </ol>
                  ) : null}
                </section>
              );
            })}
          </div>
        ) : null}

        {nextCursor ? (
          <button
            type="button"
            className="btn-secondary px-3 py-1.5 text-caption"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore ? t("activities.loadingMore") : t("activities.loadMore")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
