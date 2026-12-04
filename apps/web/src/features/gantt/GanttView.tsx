import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Gantt, Willow } from "@svar-ui/react-gantt";
import type { IColumnConfig, ILink, ITask } from "@svar-ui/react-gantt";
import "@svar-ui/react-gantt/all.css";
import { apiErrorMessage } from "../auth/formErrors";
import type { GanttData } from "./api";
import {
  dueDateFromExclusiveEnd,
  formatCalendarDateLocal,
} from "./calendarDates";
import { toSvarLinks, toSvarTasks } from "./mapTasks";

/** SVAR enters compact/grid-only mode when the host is ≤ 650px wide. */
const GANTT_MIN_WIDTH_PX = 720;
const GRID_WIDTH_PX = 300;

const columns: IColumnConfig[] = [
  { id: "text", header: "Task", width: 220, resize: true },
  { id: "start", header: "Start", width: 100, align: "center" },
];

type Props = {
  data: GanttData;
  readonly: boolean;
  onReschedule: (input: { taskId: string; startDate: string; dueDate: string }) => Promise<unknown>;
  onCreateLink: (input: { predecessorId: string; successorId: string }) => Promise<unknown>;
  onDeleteLink: (dependencyId: string) => Promise<unknown>;
  onOpenTask: (taskId: string) => void;
  onError: (message: string) => void;
};

export function GanttView({
  data,
  readonly,
  onReschedule,
  onCreateLink,
  onDeleteLink,
  onOpenTask,
  onError,
}: Props) {
  const { t: tc } = useTranslation("common");
  const tasks = useMemo(() => toSvarTasks(data), [data]);
  const links = useMemo(() => toSvarLinks(data), [data]);

  return (
    <div className="min-h-0 w-full flex-1 overflow-auto rounded-md border border-neutral-200 bg-white">
      {/*
        Host must stay wider than SVAR's 650px compact threshold, otherwise
        displayMode is forced to "grid" and the timeline chart width collapses to 0.
      */}
      <div style={{ minWidth: GANTT_MIN_WIDTH_PX, height: "calc(100vh - 10rem)", minHeight: "28rem" }}>
        <Willow fonts={false}>
          <Gantt
            tasks={tasks}
            links={links}
            columns={columns}
            readonly={readonly}
            cellBorders="column"
            displayMode="all"
            gridWidth={GRID_WIDTH_PX}
            onSelectTask={(ev: { id?: string | number | null }) => {
              if (ev.id == null) {
                return;
              }
              onOpenTask(String(ev.id));
            }}
            onUpdateTask={(ev) => {
              if (readonly || ev.inProgress) {
                return;
              }
              const task = ev.task as ITask;
              const start = task.start ? formatCalendarDateLocal(task.start) : null;
              const due = task.end ? dueDateFromExclusiveEnd(task.end) : start;
              if (!start || !due) {
                return;
              }
              void onReschedule({
                taskId: String(ev.id),
                startDate: start,
                dueDate: due,
              }).catch((error) => {
                onError(apiErrorMessage(tc, error));
              });
            }}
            onAddLink={(ev) => {
              if (readonly) {
                return;
              }
              const link = ev.link as ILink;
              if (!link.source || !link.target) {
                return;
              }
              void onCreateLink({
                predecessorId: String(link.source),
                successorId: String(link.target),
              }).catch((error) => {
                onError(apiErrorMessage(tc, error));
              });
            }}
            onDeleteLink={(ev) => {
              if (readonly) {
                return;
              }
              void onDeleteLink(String(ev.id)).catch((error) => {
                onError(apiErrorMessage(tc, error));
              });
            }}
          />
        </Willow>
      </div>
    </div>
  );
}
