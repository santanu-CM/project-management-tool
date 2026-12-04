import { useCallback, useEffect, useRef, useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { GripVertical, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ActionsMenu } from "../shell/ActionsMenu";
import { useDismiss } from "../shell/useDismiss";
import { AddTaskForm } from "./AddTaskForm";
import type { BoardList, BoardTask, OrgMember } from "./api";
import { columnSortId, listDropId } from "./order";
import { canMutateTask } from "./permissions";
import { TaskCard } from "./TaskCard";
import { resolveAvatarPeople } from "./UserAvatar";

export function BoardColumn({
  list,
  membersById,
  titlesById,
  timeZone,
  canCreate,
  canDrag,
  canManageLists,
  listCount,
  userId,
  role,
  createPending,
  createError,
  renamePending,
  renameError,
  deletePending,
  deleteError,
  loadMorePending,
  onCreate,
  onRename,
  onDeleteList,
  onClearDeleteError,
  onLoadMore,
  onOpenTask,
  onDeleteTask,
}: {
  list: BoardList;
  membersById: Map<string, OrgMember>;
  titlesById: Map<string, string>;
  timeZone: string;
  canCreate: boolean;
  canDrag: boolean;
  canManageLists: boolean;
  listCount: number;
  userId: string | undefined;
  role: string | undefined;
  createPending: boolean;
  createError?: string;
  renamePending: boolean;
  renameError?: string;
  deletePending: boolean;
  deleteError?: string;
  loadMorePending?: boolean;
  onCreate: (title: string) => Promise<void> | void;
  onRename: (input: { name: string; isDoneColumn: boolean }) => Promise<void> | void;
  onDeleteList: () => Promise<void> | void;
  onClearDeleteError: () => void;
  onLoadMore: () => void;
  onOpenTask: (taskId: string) => void;
  onDeleteTask: (task: BoardTask) => void;
}) {
  const { t } = useTranslation("board");
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: listDropId(list.id),
    disabled: !canDrag,
  });
  const {
    attributes,
    listeners,
    setNodeRef: setSortableRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: columnSortId(list.id),
    disabled: !canManageLists,
    data: { type: "column" as const, listId: list.id },
  });

  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(list.name);
  const [draftDone, setDraftDone] = useState(list.isDoneColumn);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const confirmRef = useRef<HTMLDivElement>(null);
  const closeConfirm = useCallback(() => {
    setConfirmDelete(false);
    onClearDeleteError();
  }, [onClearDeleteError]);
  useDismiss(confirmDelete, closeConfirm, confirmRef);

  useEffect(() => {
    if (!editing) {
      setDraftName(list.name);
      setDraftDone(list.isDoneColumn);
    }
  }, [list.name, list.isDoneColumn, editing]);

  const taskIds = list.tasks.map((task) => task.id);
  const canDeleteList = canManageLists && listCount > 1;

  const commitRename = () => {
    const next = draftName.trim();
    if (!next || renamePending) {
      setDraftName(list.name);
      setDraftDone(list.isDoneColumn);
      setEditing(false);
      return;
    }
    if (next === list.name && draftDone === list.isDoneColumn) {
      setEditing(false);
      return;
    }
    void Promise.resolve(onRename({ name: next, isDoneColumn: draftDone }))
      .then(() => {
        setEditing(false);
      })
      .catch(() => undefined);
  };

  const startEditing = () => {
    setDraftName(list.name);
    setDraftDone(list.isDoneColumn);
    setEditing(true);
  };

  return (
    <section
      ref={setSortableRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
      }}
      className={`flex h-full min-h-0 w-72 shrink-0 flex-col border border-neutral-200 bg-neutral-50 ${
        isOver ? "border-brand-400" : ""
      }`}
    >
      <header className="flex shrink-0 items-center gap-1 border-b border-neutral-200 px-2 py-2">
        {canManageLists ? (
          <button
            type="button"
            className="inline-flex h-6 w-6 shrink-0 cursor-grab items-center justify-center text-neutral-400 hover:text-neutral-700 active:cursor-grabbing"
            aria-label={t("listActions.drag")}
            {...attributes}
            {...listeners}
          >
            <GripVertical size={14} strokeWidth={2} aria-hidden />
          </button>
        ) : null}
        <div className="min-w-0 flex-1">
          {editing && canManageLists ? (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                commitRename();
              }}
            >
              <label className="sr-only" htmlFor={`rename-list-${list.id}`}>
                {t("renameListPlaceholder")}
              </label>
              <input
                id={`rename-list-${list.id}`}
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setDraftName(list.name);
                    setDraftDone(list.isDoneColumn);
                    setEditing(false);
                  }
                }}
                autoFocus
                maxLength={120}
                disabled={renamePending}
                className="field w-full py-0.5 text-label font-medium"
              />
              <label className="flex cursor-pointer items-start gap-2 text-caption text-neutral-700">
                <input
                  type="checkbox"
                  checked={draftDone}
                  onChange={(event) => setDraftDone(event.target.checked)}
                  disabled={renamePending}
                  className="mt-0.5"
                />
                <span>
                  <span className="block font-medium text-neutral-900">
                    {t("completionColumn.label")}
                  </span>
                  <span className="mt-0.5 block text-neutral-500">{t("completionColumn.hint")}</span>
                </span>
              </label>
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={renamePending || !draftName.trim()}
                  className="btn-primary px-2.5 py-1 text-caption"
                >
                  {t("renameListSave")}
                </button>
                <button
                  type="button"
                  className="btn-quiet px-2.5 py-1 text-caption"
                  disabled={renamePending}
                  onClick={() => {
                    setDraftName(list.name);
                    setDraftDone(list.isDoneColumn);
                    setEditing(false);
                  }}
                >
                  {t("addListCancel")}
                </button>
              </div>
              {renameError ? (
                <p className="text-caption text-danger" role="alert">
                  {renameError}
                </p>
              ) : null}
            </form>
          ) : (
            <div className="flex min-w-0 items-baseline gap-1.5">
              <button
                type="button"
                className={`min-w-0 truncate text-left text-label font-medium text-neutral-900 ${
                  canManageLists ? "hover:text-brand-600" : "cursor-default"
                }`}
                disabled={!canManageLists}
                aria-label={canManageLists ? t("listActions.rename") : undefined}
                title={canManageLists ? t("listActions.renameHint") : undefined}
                onClick={() => {
                  if (!canManageLists) {
                    return;
                  }
                  startEditing();
                }}
              >
                {list.name}
              </button>
              <span className="shrink-0 text-caption tabular-nums text-neutral-500">
                ({list.taskCount})
              </span>
              {list.isDoneColumn ? (
                <span className="shrink-0 text-caption font-medium text-success">
                  {t("completionColumn.badge")}
                </span>
              ) : null}
            </div>
          )}
        </div>
        {canManageLists ? (
          <ActionsMenu
            label={t("listActions.menu")}
            items={[
              {
                id: "rename",
                label: t("listActions.rename"),
                icon: Pencil,
                onSelect: startEditing,
              },
              {
                id: "delete",
                label: t("listActions.delete"),
                icon: Trash2,
                danger: true,
                onSelect: () => {
                  onClearDeleteError();
                  setConfirmDelete(true);
                },
              },
            ]}
          />
        ) : null}
      </header>

      {confirmDelete ? (
        <div
          ref={confirmRef}
          data-overlay-root
          role="alertdialog"
          aria-labelledby={`delete-list-${list.id}`}
          className="shrink-0 space-y-2 border-b border-neutral-200 bg-neutral-50 px-3 py-2"
        >
          <p id={`delete-list-${list.id}`} className="text-caption text-neutral-800">
            {canDeleteList
              ? t("listActions.deleteConfirm", { name: list.name })
              : t("listActions.deleteLastBlocked")}
          </p>
          {deleteError ? (
            <p className="text-caption text-danger" role="alert">
              {deleteError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="px-2 py-1 text-caption text-neutral-600 hover:text-neutral-900"
              disabled={deletePending}
              onClick={closeConfirm}
            >
              {t("listActions.deleteCancel")}
            </button>
            {canDeleteList ? (
              <button
                type="button"
                className="px-2 py-1 text-caption font-medium text-danger hover:bg-danger/10 disabled:opacity-50"
                disabled={deletePending}
                onClick={() => {
                  void Promise.resolve(onDeleteList())
                    .then(() => {
                      setConfirmDelete(false);
                    })
                    .catch(() => undefined);
                }}
              >
                {t("listActions.deleteConfirmAction")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div
        ref={setDropRef}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 py-2"
      >
        <SortableContext items={taskIds} strategy={verticalListSortingStrategy} disabled={!canDrag}>
          {list.tasks.length === 0 ? (
            <p className="px-1 py-6 text-center text-caption text-neutral-500">{t("emptyColumn")}</p>
          ) : (
            list.tasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                assignees={resolveAvatarPeople(task.assigneeUserIds, membersById)}
                timeZone={timeZone}
                parentTitle={task.parentTaskId ? titlesById.get(task.parentTaskId) : undefined}
                role={role}
                userId={userId}
                sortable={canDrag && canMutateTask(role, userId, task.createdByUserId)}
                onOpen={onOpenTask}
                onDelete={onDeleteTask}
              />
            ))
          )}
        </SortableContext>
        {list.hasMore ? (
          <button
            type="button"
            className="btn-quiet w-full py-2 text-caption"
            disabled={loadMorePending}
            onClick={() => onLoadMore()}
          >
            {loadMorePending
              ? t("loadMorePending")
              : t("loadMore", {
                  remaining: Math.max(0, list.taskCount - list.tasks.length),
                })}
          </button>
        ) : null}
        {canCreate ? (
          <AddTaskForm
            listId={list.id}
            onSubmit={onCreate}
            pending={createPending}
            error={createError}
          />
        ) : null}
      </div>
    </section>
  );
}
