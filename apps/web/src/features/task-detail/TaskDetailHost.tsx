import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { listOrgMembers, type BoardData } from "../board/api";
import { boardQueryPrefix } from "../board/useBoard";
import { useTaskLists } from "../projects/useTaskLists";
import { useOrg } from "../shell/OrgContext";
import { getTask } from "./api";
import { TaskDetailPanel } from "./TaskDetailPanel";

function findTaskTitle(board: BoardData | undefined, taskId: string): string | undefined {
  if (!board) {
    return undefined;
  }
  for (const list of board.lists) {
    const task = list.tasks.find((row) => row.id === taskId);
    if (task) {
      return task.title;
    }
  }
  return undefined;
}

function pickCachedBoard(
  queryClient: ReturnType<typeof useQueryClient>,
  orgId: string,
  projectId: string,
): BoardData | undefined {
  const entries = queryClient.getQueriesData<BoardData>({
    queryKey: boardQueryPrefix(orgId, projectId),
  });
  for (const [, data] of entries) {
    if (data) {
      return data;
    }
  }
  return undefined;
}

function clearTaskModalParams(current: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(current);
  next.delete("task");
  next.delete("subtask");
  next.delete("focusTab");
  next.delete("focusId");
  return next;
}

/**
 * Route-agnostic task modal host for any page under ProjectLayout.
 * URL owns open state (`task` / `subtask` / focus*); Close clears those
 * params without changing pathname.
 */
export function TaskDetailHost() {
  const { projectId: pathProjectId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { accessToken, user } = useAuth();
  const { orgId, current: org } = useOrg();

  const stackTaskId = searchParams.get("task");
  const stackSubtaskId = searchParams.get("subtask");
  const openTaskId = stackSubtaskId ?? stackTaskId;

  const { listsQuery } = useTaskLists(accessToken, orgId, pathProjectId ?? null);

  const membersQuery = useQuery({
    queryKey: ["org-members", orgId],
    queryFn: () => listOrgMembers(accessToken!, orgId!),
    enabled: Boolean(accessToken && orgId && openTaskId),
  });

  const parentQuery = useQuery({
    queryKey: ["task", orgId, pathProjectId, stackTaskId],
    queryFn: () => getTask(accessToken!, orgId!, pathProjectId!, stackTaskId!),
    enabled: Boolean(
      accessToken && orgId && pathProjectId && stackTaskId && stackSubtaskId,
    ),
  });

  if (!openTaskId || !accessToken || !orgId || !pathProjectId || !user) {
    return null;
  }

  const board = pickCachedBoard(queryClient, orgId, pathProjectId);
  const stackParentTitle = stackSubtaskId
    ? findTaskTitle(board, stackTaskId ?? "") ?? parentQuery.data?.title
    : undefined;

  return (
    <TaskDetailPanel
      accessToken={accessToken}
      orgId={orgId}
      projectId={pathProjectId}
      taskId={openTaskId}
      role={org?.role}
      userId={user.id}
      timeZone={user.timezone ?? "UTC"}
      members={membersQuery.data ?? []}
      board={board}
      taskLists={listsQuery.data ?? []}
      stackParentTitle={stackParentTitle}
      onClose={() => {
        setSearchParams((current) => clearTaskModalParams(current), { replace: true });
      }}
      onOpenSubtask={(subtaskId) => {
        setSearchParams(
          (current) => {
            const next = new URLSearchParams(current);
            next.set("subtask", subtaskId);
            return next;
          },
          { replace: true },
        );
      }}
      onBackToParent={() => {
        setSearchParams(
          (current) => {
            const next = new URLSearchParams(current);
            next.delete("subtask");
            return next;
          },
          { replace: true },
        );
      }}
    />
  );
}
