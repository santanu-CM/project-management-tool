import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Trash2 } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { listManageErrorMessage } from "../board/useBoard";
import type { TaskListContainer } from "../board/api";
import { ActionsMenu } from "../shell/ActionsMenu";
import { useOrg } from "../shell/OrgContext";
import { useDismiss } from "../shell/useDismiss";
import { canManageTaskLists } from "./permissions";
import { useTaskLists } from "./useTaskLists";

function SortableTaskListRow({
  list,
  canManage,
  listCount,
  renamePending,
  renameError,
  deletePending,
  deleteError,
  onRename,
  onDelete,
  onClearDeleteError,
}: {
  list: TaskListContainer;
  canManage: boolean;
  listCount: number;
  renamePending: boolean;
  renameError?: string;
  deletePending: boolean;
  deleteError?: string;
  onRename: (name: string) => Promise<void> | void;
  onDelete: () => Promise<void> | void;
  onClearDeleteError: () => void;
}) {
  const { t } = useTranslation("board");
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: list.id,
    disabled: !canManage,
  });

  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(list.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const confirmRef = useRef<HTMLDivElement>(null);
  const closeConfirm = useCallback(() => {
    setConfirmDelete(false);
    onClearDeleteError();
  }, [onClearDeleteError]);
  useDismiss(confirmDelete, closeConfirm, confirmRef);

  const canDelete = canManage && listCount > 1;
  const selected = searchParams.get("list") === list.id;

  const selectList = () => {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("list", list.id);
        return next;
      },
      { replace: true },
    );
  };

  const commitRename = () => {
    const next = draftName.trim();
    if (!next || next === list.name || renamePending) {
      setDraftName(list.name);
      setEditing(false);
      return;
    }
    void Promise.resolve(onRename(next))
      .then(() => {
        setEditing(false);
      })
      .catch(() => undefined);
  };

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
      }}
      className="relative"
    >
      <div className="flex items-center gap-0.5 px-1 py-0.5">
        {canManage ? (
          <button
            type="button"
            className="inline-flex h-6 w-5 shrink-0 cursor-grab items-center justify-center text-neutral-400 hover:text-neutral-700 active:cursor-grabbing"
            aria-label={t("taskLists.drag")}
            {...attributes}
            {...listeners}
          >
            <GripVertical size={12} strokeWidth={2} aria-hidden />
          </button>
        ) : (
          <span className="w-5 shrink-0" aria-hidden />
        )}
        <div className="min-w-0 flex-1">
          {editing && canManage ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                commitRename();
              }}
            >
              <label className="sr-only" htmlFor={`rename-task-list-${list.id}`}>
                {t("taskLists.renamePlaceholder")}
              </label>
              <input
                id={`rename-task-list-${list.id}`}
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                onBlur={commitRename}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setDraftName(list.name);
                    setEditing(false);
                  }
                }}
                autoFocus
                maxLength={120}
                disabled={renamePending}
                className="field w-full py-0.5 text-caption"
              />
              {renameError ? (
                <p className="mt-0.5 text-caption text-danger" role="alert">
                  {renameError}
                </p>
              ) : null}
            </form>
          ) : (
            <button
              type="button"
              className={`block w-full truncate rounded px-1.5 py-1 text-left text-caption ${
                selected
                  ? "bg-brand-50 font-medium text-brand-600"
                  : "text-neutral-700 hover:bg-neutral-50 hover:text-neutral-900"
              }`}
              onClick={selectList}
              onDoubleClick={() => {
                if (!canManage) {
                  return;
                }
                setDraftName(list.name);
                setEditing(true);
              }}
            >
              {list.name}
            </button>
          )}
        </div>
        {canManage ? (
          <ActionsMenu
            label={t("taskLists.menu")}
            items={[
              {
                id: "rename",
                label: t("taskLists.rename"),
                onSelect: () => {
                  setDraftName(list.name);
                  setEditing(true);
                },
              },
              {
                id: "delete",
                label: t("taskLists.delete"),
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
      </div>

      {confirmDelete ? (
        <div
          ref={confirmRef}
          data-overlay-root
          role="alertdialog"
          aria-labelledby={`delete-task-list-${list.id}`}
          className="mx-1 mb-1 space-y-1.5 border border-neutral-200 bg-white px-2 py-1.5"
        >
          <p id={`delete-task-list-${list.id}`} className="text-caption text-neutral-800">
            {canDelete
              ? t("taskLists.deleteConfirm", { name: list.name })
              : t("taskLists.deleteLastBlocked")}
          </p>
          {deleteError ? (
            <p className="text-caption text-danger" role="alert">
              {deleteError}
            </p>
          ) : null}
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              className="px-1.5 py-0.5 text-caption text-neutral-600 hover:text-neutral-900"
              disabled={deletePending}
              onClick={closeConfirm}
            >
              {t("taskLists.deleteCancel")}
            </button>
            {canDelete ? (
              <button
                type="button"
                className="px-1.5 py-0.5 text-caption font-medium text-danger hover:bg-danger/10 disabled:opacity-50"
                disabled={deletePending}
                onClick={() => {
                  void Promise.resolve(onDelete())
                    .then(() => {
                      setConfirmDelete(false);
                    })
                    .catch(() => undefined);
                }}
              >
                {t("taskLists.deleteConfirmAction")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AddTaskListForm({
  onSubmit,
  pending,
  error,
}: {
  onSubmit: (name: string) => Promise<void> | void;
  pending: boolean;
  error?: string;
}) {
  const { t } = useTranslation("board");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");

  if (!open) {
    return (
      <button
        type="button"
        className="mx-2 mt-1 px-1.5 py-1 text-left text-caption font-medium text-brand-500 hover:bg-neutral-50 hover:text-brand-600"
        onClick={() => setOpen(true)}
      >
        {t("taskLists.add")}
      </button>
    );
  }

  return (
    <form
      className="mx-2 mt-1 space-y-1.5 border border-neutral-200 bg-neutral-50 px-2 py-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const next = name.trim();
        if (!next || pending) {
          return;
        }
        void Promise.resolve(onSubmit(next))
          .then(() => {
            setName("");
            setOpen(false);
          })
          .catch(() => undefined);
      }}
    >
      <label className="sr-only" htmlFor="add-task-list-name">
        {t("taskLists.addPlaceholder")}
      </label>
      <input
        id="add-task-list-name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder={t("taskLists.addPlaceholder")}
        autoFocus
        maxLength={120}
        className="field w-full py-0.5 text-caption"
      />
      {error ? (
        <p className="text-caption text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex gap-1.5">
        <button
          type="submit"
          disabled={pending || !name.trim()}
          className="btn-primary px-2 py-0.5 text-caption"
        >
          {t("taskLists.addSubmit")}
        </button>
        <button
          type="button"
          className="btn-quiet px-2 py-0.5 text-caption"
          onClick={() => {
            setOpen(false);
            setName("");
          }}
        >
          {t("taskLists.addCancel")}
        </button>
      </div>
    </form>
  );
}

export function TaskListsRail() {
  const { t } = useTranslation("board");
  const { t: tc } = useTranslation("common");
  const { projectId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { accessToken } = useAuth();
  const { orgId, current: org } = useOrg();
  const canManage = canManageTaskLists(org?.role);
  const {
    listsQuery,
    createMutation,
    renameMutation,
    deleteMutation,
    reorderMutation,
  } = useTaskLists(accessToken, orgId, projectId ?? null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const lists = listsQuery.data ?? [];
  const selected = searchParams.get("list") ?? "all";
  const isAll = selected === "all" || !selected;

  const selectAll = () => {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("list", "all");
        return next;
      },
      { replace: true },
    );
  };

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id || !canManage) {
      return;
    }
    const oldIndex = lists.findIndex((row) => row.id === active.id);
    const newIndex = lists.findIndex((row) => row.id === over.id);
    if (oldIndex < 0 || newIndex < 0) {
      return;
    }
    const orderedIds = arrayMove(
      lists.map((row) => row.id),
      oldIndex,
      newIndex,
    );
    reorderMutation.mutate(orderedIds);
  };

  // After deleting the selected list, fall back to All
  const handleDelete = async (taskListId: string) => {
    await deleteMutation.mutateAsync(taskListId);
    if (searchParams.get("list") === taskListId) {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set("list", "all");
          return next;
        },
        { replace: true },
      );
    }
  };

  return (
    <aside className="flex w-[13rem] shrink-0 flex-col border-r border-neutral-200 bg-white">
      <div className="border-b border-neutral-200 px-3 py-2">
        <p className="text-caption font-medium text-neutral-500">{t("taskLists.title")}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        <button
          type="button"
          onClick={selectAll}
          className={`mx-1 mb-0.5 block w-[calc(100%-0.5rem)] truncate rounded px-2 py-1.5 text-left text-caption ${
            isAll
              ? "bg-brand-50 font-medium text-brand-600"
              : "text-neutral-700 hover:bg-neutral-50 hover:text-neutral-900"
          }`}
        >
          {t("taskLists.all")}
        </button>

        {listsQuery.isPending ? (
          <p className="px-3 py-2 text-caption text-neutral-500">{t("taskLists.loading")}</p>
        ) : listsQuery.isError ? (
          <p className="px-3 py-2 text-caption text-danger" role="alert">
            {t("taskLists.loadError")}
          </p>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext
              items={lists.map((row) => row.id)}
              strategy={verticalListSortingStrategy}
              disabled={!canManage}
            >
              {lists.map((list) => (
                <SortableTaskListRow
                  key={list.id}
                  list={list}
                  canManage={canManage}
                  listCount={lists.length}
                  renamePending={
                    renameMutation.isPending && renameMutation.variables?.taskListId === list.id
                  }
                  renameError={
                    renameMutation.isError && renameMutation.variables?.taskListId === list.id
                      ? listManageErrorMessage(t, tc, renameMutation.error, "taskListRenameFailed")
                      : undefined
                  }
                  deletePending={
                    deleteMutation.isPending && deleteMutation.variables === list.id
                  }
                  deleteError={
                    deleteMutation.isError && deleteMutation.variables === list.id
                      ? listManageErrorMessage(t, tc, deleteMutation.error, "taskListDeleteFailed")
                      : undefined
                  }
                  onRename={async (name) => {
                    await renameMutation.mutateAsync({ taskListId: list.id, name });
                  }}
                  onDelete={async () => {
                    await handleDelete(list.id);
                  }}
                  onClearDeleteError={() => {
                    deleteMutation.reset();
                  }}
                />
              ))}
            </SortableContext>
          </DndContext>
        )}

        {reorderMutation.isError ? (
          <p className="px-3 py-1 text-caption text-danger" role="alert">
            {listManageErrorMessage(t, tc, reorderMutation.error, "taskListReorderFailed")}
          </p>
        ) : null}

        {canManage ? (
          <AddTaskListForm
            onSubmit={async (name) => {
              await createMutation.mutateAsync(name);
            }}
            pending={createMutation.isPending}
            error={
              createMutation.isError
                ? listManageErrorMessage(t, tc, createMutation.error, "taskListCreateFailed")
                : undefined
            }
          />
        ) : null}
      </div>
    </aside>
  );
}
