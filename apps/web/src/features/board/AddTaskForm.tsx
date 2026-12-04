import { useState } from "react";
import { useTranslation } from "react-i18next";

export function AddTaskForm({
  listId,
  onSubmit,
  pending,
  error,
}: {
  listId: string;
  onSubmit: (title: string) => Promise<void> | void;
  pending: boolean;
  error?: string;
}) {
  const { t } = useTranslation("board");
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");

  if (!open) {
    return (
      <button
        type="button"
        className="mt-2 w-full px-1 py-1.5 text-left text-caption font-medium text-brand-500 hover:text-brand-600"
        onClick={() => setOpen(true)}
      >
        {t("addTask")}
      </button>
    );
  }

  return (
    <form
      className="mt-2 space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const next = title.trim();
        if (!next || pending) {
          return;
        }
        void Promise.resolve(onSubmit(next))
          .then(() => {
            setTitle("");
            setOpen(false);
          })
          .catch(() => undefined);
      }}
    >
      <label className="sr-only" htmlFor={`add-task-${listId}`}>
        {t("addTaskPlaceholder")}
      </label>
      <input
        id={`add-task-${listId}`}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder={t("addTaskPlaceholder")}
        autoFocus
        className="field w-full"
      />
      {error ? <p className="text-caption text-danger">{error}</p> : null}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={pending || !title.trim()}
          className="btn-primary px-2.5 py-1 text-caption"
        >
          {t("addTaskSubmit")}
        </button>
        <button
          type="button"
          className="btn-quiet px-2.5 py-1 text-caption"
          onClick={() => {
            setOpen(false);
            setTitle("");
          }}
        >
          {t("addTaskCancel")}
        </button>
      </div>
    </form>
  );
}
