import type { BoardData, BoardTask, MovePlacement } from "./api";

export const listDropId = (listId: string) => `list:${listId}`;

export function parseListDropId(id: string): string | null {
  return id.startsWith("list:") ? id.slice(5) : null;
}

/** Sortable id for a Kanban column (distinct from task UUIDs and list drop ids). */
export const columnSortId = (listId: string) => `col:${listId}`;

export function parseColumnSortId(id: string): string | null {
  return id.startsWith("col:") ? id.slice(4) : null;
}

export type ComputedMove = {
  taskId: string;
  stageId: string;
  placement: MovePlacement;
  /** Index within the *loaded* window - used only for optimistic UI. */
  loadedIndex: number;
};

function listOfTask(board: BoardData, taskId: string) {
  return board.lists.find((list) => list.tasks.some((task) => task.id === taskId));
}

function arrayMove(ids: string[], from: number, to: number): string[] {
  const next = [...ids];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export type ColumnOrder = Record<string, string[]>;

export function columnsFromBoard(board: BoardData): ColumnOrder {
  return Object.fromEntries(board.lists.map((list) => [list.id, list.tasks.map((task) => task.id)]));
}

export function findListIdForItem(columns: ColumnOrder, id: string): string | undefined {
  const fromListDrop = parseListDropId(id);
  if (fromListDrop && fromListDrop in columns) {
    return fromListDrop;
  }
  // Column sortable id (`col:uuid`) - empty columns often collide here instead of list:uuid
  const fromColumn = parseColumnSortId(id);
  if (fromColumn && fromColumn in columns) {
    return fromColumn;
  }
  if (id in columns) {
    return id;
  }
  return Object.keys(columns).find((listId) => columns[listId].includes(id));
}

function sameOrder(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export function moveItemInColumns(columns: ColumnOrder, activeId: string, overId: string): ColumnOrder | null {
  const from = findListIdForItem(columns, activeId);
  const to = findListIdForItem(columns, overId);
  if (!from || !to) {
    return null;
  }
  const fromIds = columns[from];
  const toIds = columns[to];
  const fromIndex = fromIds.indexOf(activeId);
  if (fromIndex < 0) {
    return null;
  }

  const overIsList =
    Boolean(parseListDropId(overId)) || Boolean(parseColumnSortId(overId)) || overId === to;
  if (from === to) {
    if (overIsList) {
      // Drop on column body / end zone -> move to end of the loaded window.
      if (fromIndex === fromIds.length - 1) {
        return null;
      }
      const next = [...fromIds.filter((id) => id !== activeId), activeId];
      if (sameOrder(fromIds, next)) {
        return null;
      }
      return { ...columns, [from]: next };
    }
    const overIndex = toIds.indexOf(overId);
    if (overIndex < 0 || overIndex === fromIndex) {
      return null;
    }
    const next = arrayMove(fromIds, fromIndex, overIndex);
    if (sameOrder(fromIds, next)) {
      return null;
    }
    return { ...columns, [from]: next };
  }

  const nextFrom = fromIds.filter((id) => id !== activeId);
  const nextTo = toIds.filter((id) => id !== activeId);
  const insertAt = overIsList ? nextTo.length : toIds.indexOf(overId);
  if (insertAt < 0) {
    return null;
  }
  nextTo.splice(Math.min(insertAt, nextTo.length), 0, activeId);
  return { ...columns, [from]: nextFrom, [to]: nextTo };
}

/**
 * Resolve anchor/`place:"end"` from the optimistic loaded-window order.
 * Dropping on the column end zone while hasMore=true must send place:"end"
 * (true column end), not afterTaskId of the last loaded card.
 */
export function placementFromLoadedOrder(
  orderedIdsIncludingMoved: string[],
  taskId: string,
  opts: { hasMore: boolean; dropWasColumnEnd: boolean },
): { placement: MovePlacement; loadedIndex: number } | null {
  const loadedIndex = orderedIdsIncludingMoved.indexOf(taskId);
  if (loadedIndex < 0) {
    return null;
  }
  if (loadedIndex === 0) {
    return { placement: { afterTaskId: null }, loadedIndex };
  }
  const atLoadedEnd = loadedIndex === orderedIdsIncludingMoved.length - 1;
  if (atLoadedEnd && opts.hasMore && opts.dropWasColumnEnd) {
    return { placement: { place: "end" }, loadedIndex };
  }
  return {
    placement: { afterTaskId: orderedIdsIncludingMoved[loadedIndex - 1]! },
    loadedIndex,
  };
}

export function computedMoveFromColumns(
  origin: ColumnOrder,
  next: ColumnOrder,
  taskId: string,
  opts: {
    overId: string | null;
    hasMoreByStage: Record<string, boolean>;
  },
): ComputedMove | null {
  const destStageId = findListIdForItem(next, taskId);
  if (!destStageId) {
    return null;
  }
  const destIds = next[destStageId];
  const originListId = findListIdForItem(origin, taskId);
  const originIndex = originListId ? origin[originListId].indexOf(taskId) : -1;
  const loadedIndex = destIds.indexOf(taskId);
  if (loadedIndex < 0) {
    return null;
  }
  if (originListId === destStageId && originIndex === loadedIndex) {
    return null;
  }
  const dropWasColumnEnd = Boolean(
    opts.overId && (parseListDropId(opts.overId) || parseColumnSortId(opts.overId)),
  );
  const resolved = placementFromLoadedOrder(destIds, taskId, {
    hasMore: Boolean(opts.hasMoreByStage[destStageId]),
    dropWasColumnEnd,
  });
  if (!resolved) {
    return null;
  }
  return {
    taskId,
    stageId: destStageId,
    placement: resolved.placement,
    loadedIndex: resolved.loadedIndex,
  };
}

/** @deprecated Prefer computedMoveFromColumns with placement opts. */
export function computeMove(board: BoardData, activeId: string, overId: string): ComputedMove | null {
  const source = listOfTask(board, activeId);
  const destStageId =
    parseListDropId(overId) ?? parseColumnSortId(overId) ?? listOfTask(board, overId)?.id;
  if (!source || !destStageId) {
    return null;
  }
  const dest = board.lists.find((list) => list.id === destStageId);
  if (!dest) {
    return null;
  }

  const sourceIds = source.tasks.map((task) => task.id);
  const destIds = dest.tasks.map((task) => task.id);
  const activeIndex = sourceIds.indexOf(activeId);
  if (activeIndex < 0) {
    return null;
  }

  let nextDestIds: string[];
  if (source.id === dest.id) {
    const overIndex =
      parseListDropId(overId) || parseColumnSortId(overId) ? destIds.length - 1 : destIds.indexOf(overId);
    if (overIndex < 0) {
      return null;
    }
    nextDestIds = arrayMove(destIds, activeIndex, overIndex);
  } else {
    nextDestIds = destIds.filter((id) => id !== activeId);
    const insertAt =
      parseListDropId(overId) || parseColumnSortId(overId) ? nextDestIds.length : destIds.indexOf(overId);
    if (insertAt < 0) {
      return null;
    }
    nextDestIds.splice(insertAt, 0, activeId);
  }

  const origin = columnsFromBoard(board);
  const next = { ...origin, [dest.id]: nextDestIds };
  if (source.id !== dest.id) {
    next[source.id] = sourceIds.filter((id) => id !== activeId);
  }
  return computedMoveFromColumns(origin, next, activeId, {
    overId,
    hasMoreByStage: Object.fromEntries(board.lists.map((list) => [list.id, list.hasMore])),
  });
}

export function applyTaskMove(board: BoardData, move: ComputedMove): BoardData {
  let moving: BoardTask | undefined;
  let sourceStageId: string | undefined;
  const stripped = board.lists.map((list) => {
    const kept = list.tasks.filter((task) => {
      if (task.id === move.taskId) {
        moving = task;
        sourceStageId = list.id;
        return false;
      }
      return true;
    });
    return { ...list, tasks: kept };
  });
  if (!moving) {
    return board;
  }
  const relocated = { ...moving, stageId: move.stageId };
  const crossColumn = sourceStageId !== move.stageId;
  return {
    ...board,
    lists: stripped.map((list) => {
      let taskCount = list.taskCount;
      if (crossColumn) {
        if (list.id === sourceStageId) {
          taskCount = Math.max(0, taskCount - 1);
        }
        if (list.id === move.stageId) {
          taskCount = taskCount + 1;
        }
      }
      if (list.id !== move.stageId) {
        return { ...list, taskCount };
      }
      const tasks = [...list.tasks];
      const index = Math.max(0, Math.min(move.loadedIndex, tasks.length));
      tasks.splice(index, 0, relocated);
      return {
        ...list,
        tasks,
        taskCount,
        // Prefix length changed; nextOffset tracks how many are loaded.
        nextOffset: tasks.length,
        hasMore: tasks.length < taskCount,
      };
    }),
  };
}

export function mergeMovedTask(board: BoardData, moved: BoardTask): BoardData {
  return {
    ...board,
    lists: board.lists.map((list) => ({
      ...list,
      tasks: list.tasks.map((task) => (task.id === moved.id ? { ...task, ...moved } : task)),
    })),
  };
}

export function appendColumnTasks(
  board: BoardData,
  stageId: string,
  page: { tasks: BoardTask[]; taskCount: number; hasMore: boolean; nextOffset: number },
): BoardData {
  return {
    ...board,
    lists: board.lists.map((list) => {
      if (list.id !== stageId) {
        return list;
      }
      const seen = new Set(list.tasks.map((task) => task.id));
      const appended = page.tasks.filter((task) => !seen.has(task.id));
      const tasks = [...list.tasks, ...appended];
      return {
        ...list,
        tasks,
        taskCount: page.taskCount,
        hasMore: page.hasMore,
        nextOffset: page.nextOffset,
      };
    }),
  };
}

/**
 * When load-more grows a column while a drag draft is active, append newly
 * loaded ids to the draft/origin windows so they stay visible and do not look
 * like the user moved them (same relative append on both sides).
 */
export function mergeBoardIdsIntoColumns(columns: ColumnOrder, board: BoardData): ColumnOrder {
  let changed = false;
  const next: ColumnOrder = { ...columns };
  for (const list of board.lists) {
    const held = next[list.id] ?? [];
    const seen = new Set(held);
    const extra = list.tasks.map((task) => task.id).filter((id) => !seen.has(id));
    if (extra.length === 0) {
      continue;
    }
    next[list.id] = [...held, ...extra];
    changed = true;
  }
  return changed ? next : columns;
}

export function initials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) {
    return "?";
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
