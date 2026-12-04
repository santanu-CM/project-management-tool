import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { apiErrorMessage } from "../auth/formErrors";
import { useAuth } from "../auth/AuthContext";
import { useOrg } from "../shell/OrgContext";
import { useProject } from "../shell/ProjectContext";
import { useTaskLists } from "../projects/useTaskLists";
import { BoardView } from "./BoardView";
import type { BoardTask } from "./api";
import { canCreateTasks, canManageStages, canWriteTasks } from "./permissions";
import {
  createErrorMessage,
  deleteErrorMessage,
  listManageErrorMessage,
  moveErrorMessage,
  useBoard,
} from "./useBoard";

export function BoardPage() {
  const { t } = useTranslation("board");
  const { t: tc } = useTranslation("common");
  const { projectId: pathProjectId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { accessToken, user } = useAuth();
  const { orgId, current: org, ready: orgReady } = useOrg();
  const { projectsResolved, projects, projectId, setProjectId } = useProject();
  const canWrite = canWriteTasks(org?.role);
  const canCreate = canCreateTasks(org?.role);
  const canManageLists = canManageStages(org?.role);
  const listParam = searchParams.get("list");
  const taskListFilter =
    listParam && listParam !== "all" ? listParam : null;
  const columnLimitRaw = searchParams.get("columnLimit");
  const columnLimitParsed = columnLimitRaw ? Number(columnLimitRaw) : NaN;
  const limitPerColumn =
    Number.isFinite(columnLimitParsed) && columnLimitParsed >= 1 && columnLimitParsed <= 100
      ? columnLimitParsed
      : undefined;
  const {
    boardQuery,
    membersQuery,
    moveMutation,
    loadMoreMutation,
    createMutation,
    deleteMutation,
    createListMutation,
    renameListMutation,
    deleteListMutation,
    reorderListsMutation,
  } = useBoard(accessToken, orgId, pathProjectId ?? null, taskListFilter, limitPerColumn);
  const { listsQuery } = useTaskLists(accessToken, orgId, pathProjectId ?? null);
  const defaultTaskListId =
    taskListFilter ??
    listsQuery.data?.[0]?.id ??
    null;
  const cardDragEnabled = Boolean(taskListFilter);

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
      navigate(`/projects/${projectId}/tasks/board`, { replace: true });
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

  if (boardQuery.isPending) {
    return (
      <div className="px-8 py-10">
        <p className="text-body text-neutral-700">{t("loading")}</p>
      </div>
    );
  }

  if (boardQuery.isError || !boardQuery.data) {
    return (
      <div className="px-8 py-10">
        <p className="text-body text-danger" role="alert">
          {boardQuery.error ? apiErrorMessage(tc, boardQuery.error) : t("loadError")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {moveMutation.isError ? (
        <p className="px-6 pt-3 text-caption text-danger" role="alert">
          {moveErrorMessage(t, tc, moveMutation.error)}
        </p>
      ) : null}
      {deleteMutation.isError ? (
        <p className="px-6 pt-3 text-caption text-danger" role="alert">
          {deleteErrorMessage(t, tc, deleteMutation.error)}
        </p>
      ) : null}
      {reorderListsMutation.isError ? (
        <p className="px-6 pt-3 text-caption text-danger" role="alert">
          {listManageErrorMessage(t, tc, reorderListsMutation.error, "listReorderFailed")}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        <BoardView
          board={boardQuery.data}
          members={membersQuery.data ?? []}
          timeZone={user?.timezone ?? "UTC"}
          canWrite={canWrite}
          canCreate={canCreate && Boolean(defaultTaskListId)}
          canManageLists={canManageLists}
          cardDragEnabled={cardDragEnabled}
          userId={user?.id}
          role={org?.role}
          createPending={createMutation.isPending}
          createError={
            createMutation.isError ? createErrorMessage(t, tc, createMutation.error) : undefined
          }
          createListPending={createListMutation.isPending}
          createListError={
            createListMutation.isError
              ? listManageErrorMessage(t, tc, createListMutation.error, "listCreateFailed")
              : undefined
          }
          renameListPending={renameListMutation.isPending}
          renameListError={
            renameListMutation.isError
              ? listManageErrorMessage(t, tc, renameListMutation.error, "listRenameFailed")
              : undefined
          }
          renameListTargetId={renameListMutation.variables?.stageId ?? null}
          deleteListPending={deleteListMutation.isPending}
          deleteListError={
            deleteListMutation.isError
              ? listManageErrorMessage(t, tc, deleteListMutation.error, "listDeleteFailed")
              : undefined
          }
          deleteListTargetId={deleteListMutation.variables ?? null}
          loadMorePendingStageId={
            loadMoreMutation.isPending ? (loadMoreMutation.variables?.stageId ?? null) : null
          }
          onCreate={async (stageId, title) => {
            if (!defaultTaskListId) {
              return;
            }
            await createMutation.mutateAsync({
              title,
              stageId,
              taskListId: defaultTaskListId,
            });
          }}
          onCreateList={async (name, isDoneColumn) => {
            await createListMutation.mutateAsync({ name, isDoneColumn });
          }}
          onRenameList={async (stageId, input) => {
            await renameListMutation.mutateAsync({ stageId, ...input });
          }}
          onDeleteList={async (stageId) => {
            await deleteListMutation.mutateAsync(stageId);
          }}
          onClearDeleteListError={() => {
            deleteListMutation.reset();
          }}
          onReorderLists={(orderedIds) => {
            reorderListsMutation.mutate(orderedIds);
          }}
          onMove={(move) => {
            moveMutation.mutate(move);
          }}
          onLoadMore={(stageId) => {
            const column = boardQuery.data.lists.find((list) => list.id === stageId);
            if (!column?.hasMore) {
              return;
            }
            loadMoreMutation.mutate({
              stageId,
              offset: column.nextOffset,
              limit: boardQuery.data.limitPerColumn,
            });
          }}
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
          onDeleteTask={(task: BoardTask) => {
            if (!window.confirm(t("taskActions.deleteConfirm", { title: task.title }))) {
              return;
            }
            void deleteMutation.mutateAsync(task.id).then(() => {
              setSearchParams(
                (current) => {
                  const next = new URLSearchParams(current);
                  if (next.get("task") === task.id || next.get("subtask") === task.id) {
                    next.delete("task");
                    next.delete("subtask");
                  }
                  return next;
                },
                { replace: true },
              );
            });
          }}
        />
      </div>
    </div>
  );
}
