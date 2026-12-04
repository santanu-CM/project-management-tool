import type { ReactNode } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Calendar, Clock, Hash, MessageCircle, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { descriptionPlainText } from "../../lib/html";
import { formatDuration } from "../task-detail/files";
import type { BoardTask } from "./api";
import { AssigneeAvatars } from "./AssigneeAvatars";
import { formatDueDate } from "./dates";
import { LabelChip } from "./LabelChip";
import { TaskActionsMenu } from "./TaskActionsMenu";
import type { AvatarPerson } from "./UserAvatar";

const priorityClass: Record<BoardTask["priority"], string> = {
  none: "bg-neutral-200",
  low: "bg-info",
  medium: "bg-warning",
  high: "bg-warning",
  urgent: "bg-danger",
};

function InfoRow({
  icon,
  children,
  label,
}: {
  icon: ReactNode;
  children: ReactNode;
  label: string;
}) {
  return (
    <div className="flex items-center gap-2 text-caption text-neutral-700">
      <span className="inline-flex shrink-0 text-neutral-500" aria-hidden>
        {icon}
      </span>
      <span className="shrink-0 text-neutral-500">{label}</span>
      <div className="min-w-0 flex-1 text-neutral-900">{children}</div>
    </div>
  );
}

export function TaskCardFace({
  task,
  assignees,
  timeZone,
  parentTitle,
  role,
  userId,
  overlay,
  onOpen,
  onDelete,
}: {
  task: BoardTask;
  assignees: AvatarPerson[];
  timeZone: string;
  parentTitle?: string;
  role?: string;
  userId?: string;
  overlay?: boolean;
  onOpen?: (taskId: string) => void;
  onDelete?: (task: BoardTask) => void;
}) {
  const { t } = useTranslation("board");
  const snippet = descriptionPlainText(task.description);
  const start = formatDueDate(task.startDate, timeZone);
  const due = formatDueDate(task.dueDate, timeZone);
  const logged = task.loggedSeconds > 0 ? formatDuration(task.loggedSeconds) : null;
  const comments = task.commentCount > 0 ? task.commentCount : null;

  return (
    <article
      className={`border bg-white px-3 py-2.5 ${
        overlay ? "w-72 border-brand-400" : "border-neutral-200"
      }`}
    >
      <div className="flex items-start gap-2">
        {task.priority !== "none" ? (
          <span
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${priorityClass[task.priority]}`}
            title={t(`priority.${task.priority}`)}
            aria-label={t(`priority.${task.priority}`)}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <h3 className="min-w-0 flex-1 text-body font-medium text-neutral-900">{task.title}</h3>
            {!overlay && onOpen && onDelete ? (
              <TaskActionsMenu
                className="shrink-0"
                role={role}
                userId={userId}
                createdByUserId={task.createdByUserId}
                onView={() => onOpen(task.id)}
                onEdit={() => onOpen(task.id)}
                onDelete={() => onDelete(task)}
              />
            ) : null}
          </div>
          {parentTitle ? (
            <p className="mt-1 truncate text-caption text-neutral-500" title={parentTitle}>
              {t("subtaskOf", { title: parentTitle })}
            </p>
          ) : null}
        </div>
      </div>

      {snippet ? (
        <p className="mt-1.5 line-clamp-2 text-caption text-neutral-500" title={snippet}>
          {snippet}
        </p>
      ) : null}

      {task.labels.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-1">
          {task.labels.map((label) => (
            <li key={label.id}>
              <LabelChip label={label} />
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-2 space-y-1.5">
        <InfoRow icon={<Hash size={12} strokeWidth={2} />} label={t("card.taskId")}>
          {t("taskNumber", { number: task.number })}
        </InfoRow>
        {start ? (
          <InfoRow icon={<Calendar size={12} strokeWidth={2} />} label={t("card.startDate")}>
            {start}
          </InfoRow>
        ) : null}
        {due ? (
          <InfoRow icon={<Calendar size={12} strokeWidth={2} />} label={t("card.dueDate")}>
            {due}
          </InfoRow>
        ) : null}
        {assignees.length > 0 ? (
          <InfoRow icon={<Users size={12} strokeWidth={2} />} label={t("card.assignees")}>
            <AssigneeAvatars people={assignees} unassignedLabel={t("unassigned")} />
          </InfoRow>
        ) : null}
        {logged ? (
          <InfoRow icon={<Clock size={12} strokeWidth={2} />} label={t("card.loggedTime")}>
            {t("loggedTime", { duration: logged })}
          </InfoRow>
        ) : null}
      </div>

      {comments !== null ? (
        <div className="mt-2 flex items-center gap-1.5 border-t border-neutral-200 pt-2 text-caption text-neutral-500">
          <MessageCircle size={12} strokeWidth={2} aria-hidden />
          <span>{t("commentCount", { count: String(comments) })}</span>
        </div>
      ) : null}
    </article>
  );
}

export function TaskCard({
  task,
  assignees,
  timeZone,
  parentTitle,
  role,
  userId,
  sortable,
  onOpen,
  onDelete,
}: {
  task: BoardTask;
  assignees: AvatarPerson[];
  timeZone: string;
  parentTitle?: string;
  role: string | undefined;
  userId: string | undefined;
  sortable: boolean;
  onOpen: (taskId: string) => void;
  onDelete: (task: BoardTask) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({
    id: task.id,
    disabled: !sortable,
    animateLayoutChanges: () => false,
    data: { type: "task" as const },
  });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: undefined,
        opacity: isDragging ? 0.4 : 1,
      }}
      className={sortable ? "cursor-grab touch-none active:cursor-grabbing" : "cursor-pointer"}
      {...(sortable ? { ...attributes, ...listeners } : {})}
      onClick={() => onOpen(task.id)}
    >
      <TaskCardFace
        task={task}
        assignees={assignees}
        timeZone={timeZone}
        parentTitle={parentTitle}
        role={role}
        userId={userId}
        onOpen={onOpen}
        onDelete={onDelete}
      />
    </div>
  );
}
