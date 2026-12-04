import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { BoardLabel, BoardTask, OrgMember, TaskListContainer, TaskPriority } from "../board/api";
import { formatDueDate } from "../board/dates";
import { sanitizeDescriptionHtml } from "../../lib/html";
import { AssigneeField } from "./AssigneeField";
import { DescriptionEditor } from "./DescriptionEditor";
import { LabelField } from "./LabelField";

const PRIORITIES: TaskPriority[] = ["none", "low", "medium", "high", "urgent"];

function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] border-b border-neutral-200 last:border-b-0">
      <div className="bg-neutral-50 px-2 py-2 text-caption font-medium text-neutral-500">{label}</div>
      <div className="px-2 py-1.5">{children}</div>
    </div>
  );
}

export function TaskFields({
  task,
  members,
  labels,
  taskLists,
  timeZone,
  canWrite,
  canCreateLabels: canCreateLabelsProp,
  canDeleteLabels,
  pending,
  error,
  loggedTime,
  afterDescription,
  labelUsageCount,
  onPatch,
  onCreateLabel,
  onDeleteLabel,
}: {
  task: BoardTask;
  members: OrgMember[];
  labels: BoardLabel[];
  taskLists: TaskListContainer[];
  timeZone: string;
  canWrite: boolean;
  canCreateLabels: boolean;
  canDeleteLabels: boolean;
  pending: boolean;
  error?: string;
  loggedTime: string;
  afterDescription?: ReactNode;
  labelUsageCount: (labelId: string) => number;
  onPatch: (body: {
    title?: string;
    description?: string;
    taskListId?: string;
    assigneeUserIds?: string[];
    dueDate?: string | null;
    startDate?: string | null;
    priority?: TaskPriority;
    labelIds?: string[];
  }) => Promise<void>;
  onCreateLabel: (input: { name: string; color: string }) => Promise<BoardLabel>;
  onDeleteLabel: (labelId: string) => Promise<void>;
}) {
  const { t } = useTranslation("task");
  const { t: tb } = useTranslation("board");
  const [title, setTitle] = useState(task.title);

  useEffect(() => {
    setTitle(task.title);
  }, [task.id, task.title]);

  const saveTitle = () => {
    const next = title.trim();
    if (!canWrite || pending || !next || next === task.title) {
      setTitle(task.title);
      return;
    }
    void onPatch({ title: next }).catch(() => setTitle(task.title));
  };

  const currentListName =
    taskLists.find((list) => list.id === task.taskListId)?.name ?? t("taskListUnknown");

  return (
    <div className="space-y-3">
      {canWrite ? (
        <input
          aria-label={t("titleLabel")}
          value={title}
          disabled={pending}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={saveTitle}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              (event.target as HTMLInputElement).blur();
            }
          }}
          className="w-full border-0 border-b border-transparent bg-transparent text-heading font-semibold text-neutral-900 outline-none focus:border-brand-500"
        />
      ) : (
        <h2 className="text-heading font-semibold text-neutral-900">{task.title}</h2>
      )}

      <div className="section-well">
        <span className="text-caption font-medium text-neutral-500">{t("descriptionLabel")}</span>
        {canWrite ? (
          <DescriptionEditor
            key={task.id}
            value={task.description}
            disabled={pending}
            placeholder={t("descriptionPlaceholder")}
            onSave={(html) => {
              if (pending || html === task.description) {
                return;
              }
              void onPatch({ description: html });
            }}
          />
        ) : task.description.trim() ? (
          <div
            className="rich-text mt-1 text-body text-neutral-700"
            dangerouslySetInnerHTML={{ __html: sanitizeDescriptionHtml(task.description) }}
          />
        ) : (
          <p className="mt-1 text-body text-neutral-500">{t("noDescription")}</p>
        )}
      </div>

      {afterDescription}

      <div className="border border-neutral-200">
        <FieldRow label={t("taskListLabel")}>
          {canWrite && taskLists.length > 0 ? (
            <select
              value={task.taskListId}
              disabled={pending}
              onChange={(event) => {
                const next = event.target.value;
                if (next === task.taskListId) {
                  return;
                }
                void onPatch({ taskListId: next });
              }}
              className="field w-full"
              aria-label={t("taskListLabel")}
            >
              {taskLists.map((list) => (
                <option key={list.id} value={list.id}>
                  {list.name}
                </option>
              ))}
            </select>
          ) : (
            <p className="text-body text-neutral-700">{currentListName}</p>
          )}
        </FieldRow>

        <FieldRow label={t("datesLabel")}>
          <div className="flex flex-wrap gap-2">
            {canWrite ? (
              <>
                <label className="min-w-0 flex-1">
                  <span className="mb-1 block text-caption text-neutral-500">{t("startDateLabel")}</span>
                  <input
                    type="date"
                    value={task.startDate ?? ""}
                    disabled={pending}
                    onChange={(event) => {
                      const value = event.target.value;
                      void onPatch({ startDate: value === "" ? null : value });
                    }}
                    className="field w-full"
                  />
                </label>
                <label className="min-w-0 flex-1">
                  <span className="mb-1 block text-caption text-neutral-500">{t("dueDateLabel")}</span>
                  <input
                    type="date"
                    value={task.dueDate ?? ""}
                    disabled={pending}
                    onChange={(event) => {
                      const value = event.target.value;
                      void onPatch({ dueDate: value === "" ? null : value });
                    }}
                    className="field w-full"
                  />
                </label>
              </>
            ) : (
              <p className="text-body text-neutral-700">
                {t("datesValue", {
                  start: formatDueDate(task.startDate, timeZone) ?? t("noStartDate"),
                  due: formatDueDate(task.dueDate, timeZone) ?? t("noDueDate"),
                })}
              </p>
            )}
          </div>
        </FieldRow>

        <FieldRow label={t("labelsLabel")}>
          <LabelField
            selectedLabels={task.labels}
            projectLabels={labels}
            canWrite={canWrite}
            canCreate={canCreateLabelsProp}
            canDelete={canDeleteLabels}
            pending={pending}
            usageCount={labelUsageCount}
            onApply={(labelIds) => onPatch({ labelIds })}
            onCreate={onCreateLabel}
            onDelete={onDeleteLabel}
          />
        </FieldRow>

        <FieldRow label={t("assigneeLabel")}>
          <AssigneeField
            assigneeUserIds={task.assigneeUserIds}
            members={members}
            canWrite={canWrite}
            pending={pending}
            onApply={(assigneeUserIds) => onPatch({ assigneeUserIds })}
          />
        </FieldRow>

        <FieldRow label={t("timeTitle")}>
          <p className="text-body text-neutral-700">{loggedTime}</p>
        </FieldRow>

        <FieldRow label={t("priorityLabel")}>
          {canWrite ? (
            <select
              value={task.priority}
              disabled={pending}
              onChange={(event) => {
                void onPatch({ priority: event.target.value as TaskPriority });
              }}
              className="field w-full"
            >
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {tb(`priority.${priority}`)}
                </option>
              ))}
            </select>
          ) : (
            <p className="text-body text-neutral-700">{tb(`priority.${task.priority}`)}</p>
          )}
        </FieldRow>
      </div>

      {error ? (
        <p className="text-caption text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
