import type { BoardTask, TaskPriority } from "../board/api";

export type StageLike = {
  id: string;
  name: string;
  position: number;
  isDoneColumn: boolean;
};

export type TableRow = BoardTask & {
  listId: string;
  listName: string;
  listPosition: number;
  isDoneColumn: boolean;
};

export type TableTreeRow = TableRow & {
  depth: number;
  hasChildren: boolean;
};

export type DueFilter = "all" | "overdue" | "hasDate" | "none";
export type AssigneeFilter = "all" | "unassigned" | string;
export type PriorityFilter = "all" | TaskPriority;
/** Stage/column filter - named status in the UI (not Task List). */
export type StatusFilter = "all" | string;
export type SortKey = "title" | "dueDate" | "priority";
export type SortDir = "asc" | "desc";

const PRIORITY_RANK: Record<TaskPriority, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};

export function toTableRows(tasks: BoardTask[], stages: StageLike[]): TableRow[] {
  const stageById = new Map(stages.map((stage) => [stage.id, stage]));
  return tasks.map((task) => {
    const stage = stageById.get(task.stageId);
    return {
      ...task,
      listId: task.stageId,
      listName: stage?.name ?? "",
      listPosition: stage?.position ?? 0,
      isDoneColumn: stage?.isDoneColumn ?? false,
    };
  });
}

function compareRows(a: TableRow, b: TableRow, key: SortKey | null, dir: SortDir): number {
  if (!key) {
    return a.listPosition - b.listPosition || a.position - b.position || a.number - b.number;
  }
  const mul = dir === "asc" ? 1 : -1;
  let cmp = 0;
  if (key === "title") {
    cmp = a.title.localeCompare(b.title);
  } else if (key === "dueDate") {
    if (!a.dueDate && !b.dueDate) {
      cmp = 0;
    } else if (!a.dueDate) {
      return 1;
    } else if (!b.dueDate) {
      return -1;
    } else {
      cmp = a.dueDate.localeCompare(b.dueDate);
    }
  } else {
    cmp = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  }
  if (cmp !== 0) {
    return cmp * mul;
  }
  return a.listPosition - b.listPosition || a.position - b.position;
}

/**
 * Tree takes precedence over flat sort: sort roots, then siblings under each parent.
 * Orphaned subtasks (parent not in the current page) render as roots.
 * Server already sorted the page; we only re-group for parent/child display.
 */
export function buildTreeRows(
  filtered: TableRow[],
  sortKey: SortKey | null,
  sortDir: SortDir,
  collapsed: Set<string>,
): TableTreeRow[] {
  const byId = new Map(filtered.map((row) => [row.id, row]));
  const children = new Map<string, TableRow[]>();
  const roots: TableRow[] = [];

  for (const row of filtered) {
    if (row.parentTaskId && byId.has(row.parentTaskId)) {
      const bucket = children.get(row.parentTaskId) ?? [];
      bucket.push(row);
      children.set(row.parentTaskId, bucket);
    } else {
      roots.push(row);
    }
  }

  for (const [, kids] of children) {
    kids.sort((a, b) => compareRows(a, b, sortKey, sortDir));
  }
  roots.sort((a, b) => compareRows(a, b, sortKey, sortDir));

  const out: TableTreeRow[] = [];
  for (const root of roots) {
    const kids = children.get(root.id) ?? [];
    out.push({ ...root, depth: 0, hasChildren: kids.length > 0 });
    if (kids.length === 0 || collapsed.has(root.id)) {
      continue;
    }
    for (const child of kids) {
      out.push({ ...child, depth: 1, hasChildren: false });
    }
  }
  return out;
}
