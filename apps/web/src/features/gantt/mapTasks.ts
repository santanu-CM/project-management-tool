import type { ILink, ITask } from "@svar-ui/react-gantt";
import type { GanttData, GanttTask } from "./api";
import {
  exclusiveEndFromDueDate,
  inclusiveDurationDays,
  parseCalendarDateLocal,
} from "./calendarDates";

function barDates(task: GanttTask): { start: Date; end: Date; duration: number } | null {
  const startStr = task.startDate ?? task.dueDate;
  const dueStr = task.dueDate ?? task.startDate;
  if (!startStr || !dueStr) {
    return null;
  }
  const start = parseCalendarDateLocal(startStr);
  const end = exclusiveEndFromDueDate(dueStr);
  if (!start || !end) {
    return null;
  }
  return {
    start,
    end,
    duration: inclusiveDurationDays(startStr, dueStr),
  };
}

/**
 * Map API tasks to SVAR flat rows.
 *
 * Critical: never set `open: true` on a leaf. SVAR's tree walker does
 * `n.open === true && Bt2(n.data, …)` and crashes when `data` is null
 * (`Cannot read properties of null (reading 'forEach')`).
 */
export function toSvarTasks(data: GanttData): ITask[] {
  const parentIds = new Set(
    data.tasks.filter((t) => t.parentTaskId).map((t) => t.parentTaskId as string),
  );

  return data.tasks.map((task) => {
    const dates = barDates(task);
    const isParent = parentIds.has(task.id);
    const row: ITask = {
      id: task.id,
      text: `#${task.number} ${task.title}`,
      // Keep all as "task" - "summary" triggers date rollup paths we do not need.
      type: "task",
      parent: task.parentTaskId ?? 0,
      progress: task.completedAt ? 100 : 0,
    };
    if (isParent) {
      row.open = true;
    }
    if (dates) {
      row.start = dates.start;
      row.end = dates.end;
      row.duration = dates.duration;
    }
    return row;
  });
}

export function toSvarLinks(data: GanttData): ILink[] {
  return data.dependencies.map((dep) => ({
    id: dep.id,
    source: dep.predecessorId,
    target: dep.successorId,
    type: "e2s",
  }));
}
