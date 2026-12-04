import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createTaskList,
  deleteTaskList,
  listTaskLists,
  patchTaskList,
  reorderTaskLists,
  type TaskListContainer,
} from "../board/api";
import { boardQueryPrefix } from "../board/useBoard";

export function taskListsQueryKey(orgId: string, projectId: string) {
  return ["task-lists", orgId, projectId] as const;
}

export function useTaskLists(
  accessToken: string | null,
  orgId: string | null,
  projectId: string | null,
) {
  const queryClient = useQueryClient();
  const enabled = Boolean(accessToken && orgId && projectId);

  const invalidate = () => {
    if (orgId && projectId) {
      void queryClient.invalidateQueries({ queryKey: taskListsQueryKey(orgId, projectId) });
      void queryClient.invalidateQueries({ queryKey: boardQueryPrefix(orgId, projectId) });
    }
  };

  const listsQuery = useQuery({
    queryKey: orgId && projectId ? taskListsQueryKey(orgId, projectId) : ["task-lists", "idle"],
    queryFn: () => listTaskLists(accessToken!, orgId!, projectId!),
    enabled,
  });

  const createMutation = useMutation({
    mutationFn: (name: string) => createTaskList(accessToken!, orgId!, projectId!, { name }),
    onSuccess: invalidate,
  });

  const renameMutation = useMutation({
    mutationFn: (input: { taskListId: string; name: string }) =>
      patchTaskList(accessToken!, orgId!, projectId!, input.taskListId, { name: input.name }),
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: (taskListId: string) =>
      deleteTaskList(accessToken!, orgId!, projectId!, taskListId),
    onSuccess: invalidate,
  });

  const reorderMutation = useMutation({
    mutationFn: (orderedIds: string[]) =>
      reorderTaskLists(accessToken!, orgId!, projectId!, { orderedIds }),
    onMutate: (orderedIds) => {
      if (!orgId || !projectId) {
        return { snapshot: undefined };
      }
      const key = taskListsQueryKey(orgId, projectId);
      const snapshot = queryClient.getQueryData<TaskListContainer[]>(key);
      if (snapshot) {
        const byId = new Map(snapshot.map((row) => [row.id, row]));
        const next = orderedIds
          .map((id) => byId.get(id))
          .filter((row): row is TaskListContainer => Boolean(row));
        if (next.length === snapshot.length) {
          queryClient.setQueryData(key, next);
        }
      }
      void queryClient.cancelQueries({ queryKey: key });
      return { snapshot };
    },
    onError: (_error, _ids, context) => {
      if (context?.snapshot && orgId && projectId) {
        queryClient.setQueryData(taskListsQueryKey(orgId, projectId), context.snapshot);
      }
    },
    onSuccess: invalidate,
  });

  return {
    listsQuery,
    createMutation,
    renameMutation,
    deleteMutation,
    reorderMutation,
  };
}
