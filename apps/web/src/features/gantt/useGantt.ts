import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { patchTask } from "../task-detail/api";
import { createDependency, deleteDependency, getGantt } from "./api";

export function ganttQueryKey(orgId: string | null, projectId: string | null) {
  return ["gantt", orgId, projectId] as const;
}

export function useGantt(
  accessToken: string | null,
  orgId: string | null,
  projectId: string | null,
) {
  const queryClient = useQueryClient();
  const enabled = Boolean(accessToken && orgId && projectId);

  const ganttQuery = useQuery({
    queryKey: ganttQueryKey(orgId, projectId),
    queryFn: () => getGantt(accessToken!, orgId!, projectId!),
    enabled,
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ganttQueryKey(orgId, projectId) });

  const rescheduleMutation = useMutation({
    mutationFn: (input: { taskId: string; startDate: string; dueDate: string }) =>
      patchTask(accessToken!, orgId!, projectId!, input.taskId, {
        startDate: input.startDate,
        dueDate: input.dueDate,
      }),
    onSuccess: (_updated, input) => {
      // Keep an open task panel (and its history) in step with the new dates.
      void queryClient.invalidateQueries({ queryKey: ["task", orgId, projectId, input.taskId] });
      return invalidate();
    },
  });

  const createDepMutation = useMutation({
    mutationFn: (input: { predecessorId: string; successorId: string }) =>
      createDependency(accessToken!, orgId!, projectId!, input),
    onSuccess: () => invalidate(),
  });

  const deleteDepMutation = useMutation({
    mutationFn: (dependencyId: string) =>
      deleteDependency(accessToken!, orgId!, projectId!, dependencyId),
    onSuccess: () => invalidate(),
  });

  return {
    ganttQuery,
    rescheduleMutation,
    createDepMutation,
    deleteDepMutation,
    invalidate,
  };
}
