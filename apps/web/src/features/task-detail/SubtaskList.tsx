import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BoardTask } from "../board/api";

export function SubtaskList({
  subtasks,
  canWrite,
  nestedBlocked,
  pending,
  error,
  onOpen,
  onCreate,
}: {
  subtasks: BoardTask[];
  canWrite: boolean;
  nestedBlocked: boolean;
  pending: boolean;
  error?: string;
  onOpen: (taskId: string) => void;
  onCreate: (title: string) => Promise<void>;
}) {
  const { t } = useTranslation("task");
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = pending || submitting;
  const showQuickAdd = canWrite && !nestedBlocked;

  if (nestedBlocked) {
    return null;
  }

  return (
    <section className="border border-neutral-200">
      <h3 className="border-b border-neutral-200 bg-neutral-50 px-2 py-2 text-label font-medium text-neutral-900">
        {t("subtasksTitle")}
      </h3>
      {subtasks.length === 0 ? (
        <p className="px-2 py-2 text-caption text-neutral-500">{t("subtasksEmpty")}</p>
      ) : (
        <ul>
          {subtasks.map((task) => (
            <li key={task.id} className="border-b border-neutral-200 last:border-b-0">
              <button
                type="button"
                onClick={() => onOpen(task.id)}
                className="w-full px-2 py-1.5 text-left text-body text-neutral-900 hover:bg-neutral-50"
              >
                {task.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      {showQuickAdd ? (
        <form
          className="border-t border-neutral-200"
          onSubmit={(event) => {
            event.preventDefault();
            const next = title.trim();
            if (!next || busy) {
              return;
            }
            setSubmitting(true);
            void onCreate(next)
              .then(() => {
                setTitle("");
                requestAnimationFrame(() => {
                  inputRef.current?.focus();
                });
              })
              .catch(() => undefined)
              .finally(() => {
                setSubmitting(false);
              });
          }}
        >
          <input
            ref={inputRef}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t("addSubtaskPlaceholder")}
            aria-busy={busy}
            className="field w-full border-0"
          />
          {error ? (
            <p className="px-2 pb-2 text-caption text-danger" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}
