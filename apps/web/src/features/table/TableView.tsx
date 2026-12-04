import { useMemo, useState } from "react";
import { Calendar, ChevronDown, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { AddTaskForm } from "../board/AddTaskForm";
import type { BoardTask, OrgMember, StageRecord, TaskPriority } from "../board/api";
import { AssigneeAvatars } from "../board/AssigneeAvatars";
import { formatDueDate } from "../board/dates";
import { LabelChip } from "../board/LabelChip";
import { TaskActionsMenu } from "../board/TaskActionsMenu";
import { resolveAvatarPeople } from "../board/UserAvatar";
import { formatDuration } from "../task-detail/files";
import type { PageMeta } from "./api";
import {
  buildTreeRows,
  toTableRows,
  type AssigneeFilter,
  type DueFilter,
  type PriorityFilter,
  type SortDir,
  type SortKey,
  type StatusFilter,
} from "./rows";

const PRIORITIES: TaskPriority[] = ["none", "low", "medium", "high", "urgent"];

export function TableView({
  tasks,
  stages,
  page,
  members,
  timeZone,
  role,
  userId,
  canCreate,
  createPending,
  createError,
  statusId,
  assignee,
  priority,
  due,
  sortKey,
  sortDir,
  onStatusIdChange,
  onAssigneeChange,
  onPriorityChange,
  onDueChange,
  onSortChange,
  onCreate,
  onOpenTask,
  onDeleteTask,
  onPagePrevious,
  onPageNext,
}: {
  tasks: BoardTask[];
  stages: StageRecord[];
  page: PageMeta;
  members: OrgMember[];
  timeZone: string;
  role: string | undefined;
  userId: string | undefined;
  canCreate: boolean;
  createPending: boolean;
  createError?: string;
  statusId: StatusFilter;
  assignee: AssigneeFilter;
  priority: PriorityFilter;
  due: DueFilter;
  sortKey: SortKey | null;
  sortDir: SortDir;
  onStatusIdChange: (value: StatusFilter) => void;
  onAssigneeChange: (value: AssigneeFilter) => void;
  onPriorityChange: (value: PriorityFilter) => void;
  onDueChange: (value: DueFilter) => void;
  onSortChange: (key: SortKey | null, dir: SortDir) => void;
  onCreate: (stageId: string, title: string) => Promise<void> | void;
  onOpenTask: (taskId: string) => void;
  onDeleteTask: (task: BoardTask) => void;
  onPagePrevious: () => void;
  onPageNext: () => void;
}) {
  const { t } = useTranslation("board");
  const [searchParams, setSearchParams] = useSearchParams();
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const listParam = searchParams.get("list");
  const taskListActive = Boolean(listParam && listParam !== "all");

  const rows = useMemo(() => toTableRows(tasks, stages), [tasks, stages]);
  const visible = useMemo(
    () => buildTreeRows(rows, sortKey, sortDir, collapsed),
    [rows, sortKey, sortDir, collapsed],
  );

  const memberById = useMemo(() => new Map(members.map((member) => [member.userId, member])), [members]);
  const createListId = statusId !== "all" ? statusId : (stages[0]?.id ?? "");
  const filtersActive =
    statusId !== "all" ||
    assignee !== "all" ||
    priority !== "all" ||
    due !== "all" ||
    taskListActive;

  const from = page.total === 0 ? 0 : page.offset + 1;
  const to = Math.min(page.offset + page.limit, page.total);
  const canPrev = page.offset > 0;
  const canNext = page.offset + page.limit < page.total;

  function clearAllFilters() {
    onStatusIdChange("all");
    onAssigneeChange("all");
    onPriorityChange("all");
    onDueChange("all");
    if (taskListActive) {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete("list");
          return next;
        },
        { replace: true },
      );
    }
  }

  function toggleSort(key: SortKey) {
    if (sortKey !== key) {
      onSortChange(key, "asc");
      return;
    }
    if (sortDir === "asc") {
      onSortChange(key, "desc");
      return;
    }
    onSortChange(null, "asc");
  }

  function ariaSort(key: SortKey): "ascending" | "descending" | "none" {
    if (sortKey !== key) {
      return "none";
    }
    return sortDir === "asc" ? "ascending" : "descending";
  }

  function sortHint(key: SortKey) {
    if (sortKey !== key) {
      return t("table.sort.none");
    }
    return sortDir === "asc" ? t("table.sort.asc") : t("table.sort.desc");
  }

  function toggleCollapsed(taskId: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(taskId)) {
        next.delete(taskId);
      } else {
        next.add(taskId);
      }
      return next;
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-neutral-200 px-6 py-3">
        <label className="flex items-center gap-2 text-caption text-neutral-700">
          {t("table.filters.status")}
          <select
            className="field"
            value={statusId}
            onChange={(event) => onStatusIdChange(event.target.value as StatusFilter)}
          >
            <option value="all">{t("table.filters.all")}</option>
            {stages.map((stage) => (
              <option key={stage.id} value={stage.id}>
                {stage.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-caption text-neutral-700">
          {t("table.filters.assignee")}
          <select
            className="field"
            value={assignee}
            onChange={(event) => onAssigneeChange(event.target.value as AssigneeFilter)}
          >
            <option value="all">{t("table.filters.all")}</option>
            <option value="unassigned">{t("unassigned")}</option>
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-caption text-neutral-700">
          {t("table.filters.priority")}
          <select
            className="field"
            value={priority}
            onChange={(event) => onPriorityChange(event.target.value as PriorityFilter)}
          >
            <option value="all">{t("table.filters.all")}</option>
            {PRIORITIES.map((value) => (
              <option key={value} value={value}>
                {t(`priority.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-caption text-neutral-700">
          {t("table.filters.due")}
          <select
            className="field"
            value={due}
            onChange={(event) => onDueChange(event.target.value as DueFilter)}
          >
            <option value="all">{t("table.filters.all")}</option>
            <option value="overdue">{t("table.due.overdue")}</option>
            <option value="hasDate">{t("table.due.hasDate")}</option>
            <option value="none">{t("table.due.none")}</option>
          </select>
        </label>
        {filtersActive ? (
          <button
            type="button"
            className="text-caption font-medium text-brand-500 hover:text-brand-600"
            onClick={clearAllFilters}
          >
            {t("table.filters.clearAll")}
          </button>
        ) : null}
      </div>
      {canCreate && createListId ? (
        <div className="border-b border-neutral-200 px-6 py-3">
          <AddTaskForm
            listId={createListId}
            onSubmit={(title) => onCreate(createListId, title)}
            pending={createPending}
            error={createError}
          />
        </div>
      ) : null}
      {page.total === 0 ? (
        <p className="px-6 py-10 text-body text-neutral-700">
          {filtersActive ? t("table.noMatches") : t("table.empty")}
        </p>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full min-w-[56rem] border-collapse text-left">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-neutral-200">
                  <th aria-sort={ariaSort("title")} className="px-6 py-2 text-caption font-medium text-neutral-500">
                    <button
                      type="button"
                      className={`block w-full p-0 text-left text-caption font-medium ${sortKey === "title" ? "text-brand-500" : "text-neutral-500"}`}
                      onClick={() => toggleSort("title")}
                      aria-label={`${t("table.columns.title")}. ${sortHint("title")}`}
                    >
                      {t("table.columns.title")}
                    </button>
                  </th>
                  <th className="px-3 py-2 text-caption font-medium text-neutral-500">{t("table.columns.assignee")}</th>
                  <th aria-sort={ariaSort("dueDate")} className="px-3 py-2 text-caption font-medium text-neutral-500">
                    <button
                      type="button"
                      className={`block w-full p-0 text-left text-caption font-medium ${sortKey === "dueDate" ? "text-brand-500" : "text-neutral-500"}`}
                      onClick={() => toggleSort("dueDate")}
                      aria-label={`${t("table.columns.dueDate")}. ${sortHint("dueDate")}`}
                    >
                      {t("table.columns.dueDate")}
                    </button>
                  </th>
                  <th aria-sort={ariaSort("priority")} className="px-3 py-2 text-caption font-medium text-neutral-500">
                    <button
                      type="button"
                      className={`block w-full p-0 text-left text-caption font-medium ${sortKey === "priority" ? "text-brand-500" : "text-neutral-500"}`}
                      onClick={() => toggleSort("priority")}
                      aria-label={`${t("table.columns.priority")}. ${sortHint("priority")}`}
                    >
                      {t("table.columns.priority")}
                    </button>
                  </th>
                  <th className="px-3 py-2 text-caption font-medium text-neutral-500">{t("table.columns.status")}</th>
                  <th className="px-3 py-2 text-caption font-medium text-neutral-500">
                    {t("table.columns.loggedTime")}
                  </th>
                  <th className="px-3 py-2 text-caption font-medium text-neutral-500">{t("table.columns.labels")}</th>
                  <th className="px-3 py-2 pr-6 text-caption font-medium text-neutral-500">
                    <span className="sr-only">{t("table.columns.actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => {
                  const assignees = resolveAvatarPeople(row.assigneeUserIds, memberById);
                  const dueLabel = formatDueDate(row.dueDate, timeZone);
                  const isCollapsed = collapsed.has(row.id);
                  const logged =
                    row.loggedSeconds > 0 ? formatDuration(row.loggedSeconds) : null;
                  return (
                    <tr key={row.id} className="border-b border-neutral-200 even:bg-neutral-50 hover:bg-brand-50">
                      <td className="px-6 py-2.5">
                        <div className="flex items-start gap-1" style={{ paddingLeft: row.depth * 16 }}>
                          {row.hasChildren ? (
                            <button
                              type="button"
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-neutral-500 hover:text-neutral-900"
                              aria-expanded={!isCollapsed}
                              aria-label={isCollapsed ? t("table.expand") : t("table.collapse")}
                              onClick={() => toggleCollapsed(row.id)}
                            >
                              {isCollapsed ? (
                                <ChevronRight size={14} strokeWidth={2} aria-hidden />
                              ) : (
                                <ChevronDown size={14} strokeWidth={2} aria-hidden />
                              )}
                            </button>
                          ) : (
                            <span className="inline-block h-6 w-6 shrink-0" aria-hidden />
                          )}
                          <button
                            type="button"
                            className="min-w-0 flex-1 p-0 text-left text-body font-medium text-brand-500 hover:text-brand-600"
                            onClick={() => onOpenTask(row.id)}
                            aria-label={t("table.openTask", { title: row.title })}
                          >
                            <span className="mr-2 text-caption font-normal text-neutral-500">
                              #{row.number}
                            </span>
                            {row.title}
                          </button>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-body text-neutral-700">
                        <AssigneeAvatars
                          people={assignees}
                          unassignedLabel={t("unassigned")}
                        />
                      </td>
                      <td className="px-3 py-2.5 text-body text-neutral-700">
                        {dueLabel ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Calendar size={12} strokeWidth={2} className="shrink-0 text-neutral-500" aria-hidden />
                            {dueLabel}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-body text-neutral-700">{t(`priority.${row.priority}`)}</td>
                      <td className="px-3 py-2.5 text-body text-neutral-700">{row.listName}</td>
                      <td className="px-3 py-2.5 text-body text-neutral-700">{logged ?? "—"}</td>
                      <td className="px-3 py-2.5">
                        {row.labels.length === 0 ? (
                          <span className="text-body text-neutral-500">—</span>
                        ) : (
                          <ul className="flex flex-wrap gap-1">
                            {row.labels.map((label) => (
                              <li key={label.id}>
                                <LabelChip label={label} />
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="px-3 py-2.5 pr-6">
                        <TaskActionsMenu
                          role={role}
                          userId={userId}
                          createdByUserId={row.createdByUserId}
                          onView={() => onOpenTask(row.id)}
                          onEdit={() => onOpenTask(row.id)}
                          onDelete={() => onDeleteTask(row)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 px-6 py-3">
            <p className="text-caption text-neutral-600">
              {t("table.paginationShowing", { from, to, total: page.total })}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="btn-secondary"
                disabled={!canPrev}
                onClick={onPagePrevious}
              >
                {t("table.paginationPrevious")}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={!canNext}
                onClick={onPageNext}
              >
                {t("table.paginationNext")}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
