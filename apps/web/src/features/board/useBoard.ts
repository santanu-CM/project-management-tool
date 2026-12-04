import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { ApiError } from "../../lib/api";
import {
  appendColumnTasks,
  applyTaskMove,
  mergeMovedTask,
  type ComputedMove,
} from "./order";
import {
  createTask,
  createStage,
  deleteTask,
  deleteStage,
  getBoard,
  listBoardColumnTasks,
  listOrgMembers,
  moveTask,
  patchStage,
  reorderStages,
  type BoardData,
  type BoardTask,
  type MovePlacement,
} from "./api";

export function boardQueryKey(
  orgId: string,
  projectId: string,
  taskListFilter: string | null = null,
) {
  return ["board", orgId, projectId, taskListFilter ?? "all"] as const;
}

export function boardQueryPrefix(orgId: string, projectId: string) {
  return ["board", orgId, projectId] as const;
}

export function moveErrorMessage(
  t: TFunction<"board">,
  tc: TFunction<"common">,
  error: unknown,
): string {
  if (error instanceof ApiError) {
    if (error.code === "AUTH_FORBIDDEN") {
      return t("errors.moveForbidden");
    }
    return tc(`errors.${error.code}`, { defaultValue: t("errors.moveFailed") });
  }
  return t("errors.moveFailed");
}

export function createErrorMessage(
  t: TFunction<"board">,
  tc: TFunction<"common">,
  error: unknown,
): string {
  if (error instanceof ApiError) {
    if (error.code === "AUTH_FORBIDDEN") {
      return tc("errors.AUTH_FORBIDDEN");
    }
    return tc(`errors.${error.code}`, { defaultValue: t("errors.createFailed") });
  }
  return t("errors.createFailed");
}

export function deleteErrorMessage(
  t: TFunction<"board">,
  tc: TFunction<"common">,
  error: unknown,
): string {
  if (error instanceof ApiError) {
    if (error.code === "AUTH_FORBIDDEN") {
      return t("errors.deleteForbidden");
    }
    return tc(`errors.${error.code}`, { defaultValue: t("errors.deleteFailed") });
  }
  return t("errors.deleteFailed");
}

export function listManageErrorMessage(
  t: TFunction<"board">,
  tc: TFunction<"common">,
  error: unknown,
  fallbackKey:
    | "listCreateFailed"
    | "listRenameFailed"
    | "listDeleteFailed"
    | "listReorderFailed"
    | "taskListCreateFailed"
    | "taskListRenameFailed"
    | "taskListDeleteFailed"
    | "taskListReorderFailed",
): string {
  if (error instanceof ApiError) {
    if (error.code === "AUTH_FORBIDDEN") {
      return tc("errors.AUTH_FORBIDDEN");
    }
    return tc(`errors.${error.code}`, { defaultValue: t(`errors.${fallbackKey}`) });
  }
  return t(`errors.${fallbackKey}`);
}

function invalidateBoard(
  queryClient: ReturnType<typeof useQueryClient>,
  orgId: string | null,
  projectId: string | null,
) {
  if (orgId && projectId) {
    void queryClient.invalidateQueries({ queryKey: boardQueryPrefix(orgId, projectId) });
    void queryClient.invalidateQueries({ queryKey: ["project-tasks", orgId, projectId] });
  }
}

function moveBody(move: ComputedMove): { stageId: string } & MovePlacement {
  return { stageId: move.stageId, ...move.placement };
}

export function useBoard(
  accessToken: string | null,
  orgId: string | null,
  projectId: string | null,
  taskListFilter: string | null = null,
  limitPerColumn?: number,
) {
  const queryClient = useQueryClient();
  const enabled = Boolean(accessToken && orgId && projectId);
  const filterKey = taskListFilter && taskListFilter !== "all" ? taskListFilter : null;
  const cacheKey =
    orgId && projectId
      ? ([...boardQueryKey(orgId, projectId, filterKey), limitPerColumn ?? "default"] as const)
      : (["board", "idle"] as const);

  const boardQuery = useQuery({
    queryKey: cacheKey,
    queryFn: () => getBoard(accessToken!, orgId!, projectId!, filterKey, limitPerColumn),
    enabled,
  });

  const membersQuery = useQuery({
    queryKey: ["org-members", orgId],
    queryFn: () => listOrgMembers(accessToken!, orgId!),
    enabled: Boolean(accessToken && orgId),
  });

  const moveMutation = useMutation({
    mutationFn: (move: ComputedMove) =>
      moveTask(accessToken!, orgId!, projectId!, move.taskId, moveBody(move)),
    onMutate: (move) => {
      const snapshot = queryClient.getQueryData<BoardData>(cacheKey);
      if (snapshot) {
        queryClient.setQueryData(cacheKey, applyTaskMove(snapshot, move));
      }
      void queryClient.cancelQueries({ queryKey: cacheKey });
      return { snapshot };
    },
    onError: (_error, _move, context) => {
      if (context?.snapshot) {
        queryClient.setQueryData(cacheKey, context.snapshot);
      }
    },
    onSuccess: (moved: BoardTask) => {
      queryClient.setQueryData<BoardData>(cacheKey, (current) =>
        current ? mergeMovedTask(current, moved) : current,
      );
    },
  });

  const loadMoreMutation = useMutation({
    mutationFn: (input: { stageId: string; offset: number; limit?: number }) =>
      listBoardColumnTasks(accessToken!, orgId!, projectId!, input.stageId, {
        taskListId: filterKey,
        offset: input.offset,
        limit: input.limit,
      }),
    onSuccess: (page) => {
      queryClient.setQueryData<BoardData>(cacheKey, (current) =>
        current
          ? appendColumnTasks(current, page.stageId, {
              tasks: page.tasks,
              taskCount: page.taskCount,
              hasMore: page.hasMore,
              nextOffset: page.nextOffset,
            })
          : current,
      );
    },
  });

  const createMutation = useMutation({
    mutationFn: (input: { title: string; stageId: string; taskListId: string }) =>
      createTask(accessToken!, orgId!, projectId!, input),
    onSuccess: () => {
      invalidateBoard(queryClient, orgId, projectId);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (taskId: string) => deleteTask(accessToken!, orgId!, projectId!, taskId),
    onSuccess: () => {
      invalidateBoard(queryClient, orgId, projectId);
    },
  });

  const createListMutation = useMutation({
    mutationFn: (input: { name: string; isDoneColumn?: boolean }) =>
      createStage(accessToken!, orgId!, projectId!, input),
    onSuccess: () => {
      invalidateBoard(queryClient, orgId, projectId);
    },
  });

  const renameListMutation = useMutation({
    mutationFn: (input: { stageId: string; name: string; isDoneColumn: boolean }) =>
      patchStage(accessToken!, orgId!, projectId!, input.stageId, {
        name: input.name,
        isDoneColumn: input.isDoneColumn,
      }),
    onSuccess: () => {
      invalidateBoard(queryClient, orgId, projectId);
    },
  });

  const deleteListMutation = useMutation({
    mutationFn: (stageId: string) => deleteStage(accessToken!, orgId!, projectId!, stageId),
    onSuccess: () => {
      invalidateBoard(queryClient, orgId, projectId);
    },
  });

  const reorderListsMutation = useMutation({
    mutationFn: (orderedIds: string[]) =>
      reorderStages(accessToken!, orgId!, projectId!, { orderedIds }),
    onMutate: (orderedIds) => {
      const snapshot = queryClient.getQueryData<BoardData>(cacheKey);
      if (snapshot) {
        const byId = new Map(snapshot.lists.map((list) => [list.id, list]));
        const lists = orderedIds
          .map((id) => byId.get(id))
          .filter((list): list is BoardData["lists"][number] => Boolean(list));
        if (lists.length === snapshot.lists.length) {
          queryClient.setQueryData(cacheKey, { ...snapshot, lists });
        }
      }
      void queryClient.cancelQueries({ queryKey: cacheKey });
      return { snapshot };
    },
    onError: (_error, _ids, context) => {
      if (context?.snapshot) {
        queryClient.setQueryData(cacheKey, context.snapshot);
      }
    },
    onSuccess: () => {
      invalidateBoard(queryClient, orgId, projectId);
    },
  });

  return {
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
  };
}
