/**
 * Map a project Activities audit row to task-modal deep-link focus params.
 */

export type ActivityFocusTab = "comments" | "history";

export type ActivityFocusTarget = {
  focusTab: ActivityFocusTab;
  focusId: string;
};

type ActivityLike = {
  id: string;
  action: string;
  metadata?: Record<string, unknown> | null;
};

function commentIdFromMetadata(metadata: Record<string, unknown> | null | undefined): string | null {
  const raw = metadata?.commentId;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

export function activityFocusTarget(entry: ActivityLike): ActivityFocusTarget | null {
  if (entry.action === "comment.created" || entry.action === "comment.updated") {
    const commentId = commentIdFromMetadata(entry.metadata ?? undefined);
    if (!commentId) {
      return { focusTab: "history", focusId: entry.id };
    }
    return { focusTab: "comments", focusId: commentId };
  }
  return { focusTab: "history", focusId: entry.id };
}

/** Merge task + focus params onto the current URL (preserves tab/list/filters). */
export function mergeTaskFocusParams(
  current: URLSearchParams,
  taskId: string,
  focus: ActivityFocusTarget,
): URLSearchParams {
  const next = new URLSearchParams(current);
  next.set("task", taskId);
  next.delete("subtask");
  next.set("focusTab", focus.focusTab);
  next.set("focusId", focus.focusId);
  return next;
}
