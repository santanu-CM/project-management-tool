import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useDismiss } from "../shell/useDismiss";
import type { BoardLabel } from "../board/api";
import { LabelChip } from "../board/LabelChip";
import { DEFAULT_LABEL_COLOR, LABEL_COLOR_PALETTE } from "./labelPalette";

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((id, i) => id === right[i]);
}

export function LabelField({
  selectedLabels,
  projectLabels,
  canWrite,
  canCreate,
  canDelete,
  pending,
  usageCount,
  onApply,
  onCreate,
  onDelete,
}: {
  selectedLabels: BoardLabel[];
  projectLabels: BoardLabel[];
  canWrite: boolean;
  canCreate: boolean;
  canDelete: boolean;
  pending: boolean;
  usageCount: (labelId: string) => number;
  onApply: (labelIds: string[]) => Promise<void>;
  onCreate: (input: { name: string; color: string }) => Promise<BoardLabel>;
  onDelete: (labelId: string) => Promise<void>;
}) {
  const { t } = useTranslation("task");
  const selectedIds = useMemo(() => selectedLabels.map((l) => l.id), [selectedLabels]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<string[]>(selectedIds);
  const [applying, setApplying] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createColor, setCreateColor] = useState(DEFAULT_LABEL_COLOR);
  const [createError, setCreateError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<BoardLabel | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const labelsById = useMemo(
    () => new Map(projectLabels.map((l) => [l.id, l])),
    [projectLabels],
  );

  const chipLabels = useMemo(() => {
    return selectedIds
      .map((id) => labelsById.get(id) ?? selectedLabels.find((l) => l.id === id))
      .filter((l): l is BoardLabel => Boolean(l));
  }, [selectedIds, labelsById, selectedLabels]);

  const closeWithoutCommit = useCallback(() => {
    setOpen(false);
    setQuery("");
    setDraft(selectedIds);
    setCreateName("");
    setCreateColor(DEFAULT_LABEL_COLOR);
    setCreateError(null);
    setPendingDelete(null);
    setDeleteError(null);
  }, [selectedIds]);

  useDismiss(open, closeWithoutCommit, rootRef);

  useEffect(() => {
    if (!open) {
      setDraft(selectedIds);
    }
  }, [selectedIds, open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return projectLabels;
    }
    return projectLabels.filter((l) => l.name.toLowerCase().includes(q));
  }, [projectLabels, query]);

  const dirty = !sameIds(draft, selectedIds);

  const apply = async () => {
    if (!dirty || applying || pending) {
      setOpen(false);
      return;
    }
    setApplying(true);
    try {
      await onApply(draft);
      setOpen(false);
      setQuery("");
      setCreateName("");
      setCreateError(null);
    } finally {
      setApplying(false);
    }
  };

  const create = async () => {
    const name = createName.trim();
    if (!canCreate || !name || creating || pending) {
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const label = await onCreate({ name, color: createColor });
      setDraft((prev) => (prev.includes(label.id) ? prev : [...prev, label.id]));
      setCreateName("");
      setCreateColor(DEFAULT_LABEL_COLOR);
    } catch {
      setCreateError(t("errors.labelCreateFailed"));
    } finally {
      setCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!canDelete || !pendingDelete || deleting || pending) {
      return;
    }
    const labelId = pendingDelete.id;
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDelete(labelId);
      setDraft((prev) => prev.filter((id) => id !== labelId));
      setPendingDelete(null);
    } catch {
      setDeleteError(t("errors.labelDeleteFailed"));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <div className="flex flex-wrap items-center gap-1.5">
        {chipLabels.length === 0 ? (
          <span className="text-caption text-neutral-500">{t("noLabels")}</span>
        ) : (
          chipLabels.map((label) => <LabelChip key={label.id} label={label} />)
        )}
        {canWrite ? (
          <button
            type="button"
            disabled={pending || applying}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={t("labelAdd")}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-neutral-300 text-neutral-500 hover:border-brand-500 hover:text-brand-500 disabled:opacity-50"
            onClick={() => {
              setDraft(selectedIds);
              setQuery("");
              setCreateName("");
              setCreateError(null);
              setOpen((v) => !v);
            }}
          >
            <Plus size={14} strokeWidth={2} aria-hidden />
          </button>
        ) : null}
      </div>

      {open && canWrite ? (
        <div
          role="dialog"
          aria-label={t("labelPickerTitle")}
          className="absolute left-0 z-30 mt-1 w-72 border border-neutral-200 bg-white shadow-sm"
        >
          <div className="border-b border-neutral-200 p-2">
            <label htmlFor="label-picker-search" className="sr-only">
              {t("labelSearchPlaceholder")}
            </label>
            <input
              id="label-picker-search"
              type="search"
              value={query}
              autoComplete="off"
              autoFocus
              placeholder={t("labelSearchPlaceholder")}
              onChange={(e) => setQuery(e.target.value)}
              className="field w-full px-3 py-1.5 placeholder:text-neutral-500"
            />
          </div>
          <ul className="max-h-48 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <li className="px-3 py-2 text-caption text-neutral-500">{t("labelSearchEmpty")}</li>
            ) : (
              filtered.map((label) => {
                const checked = draft.includes(label.id);
                return (
                  <li key={label.id} className="flex items-center pr-1 hover:bg-neutral-50">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 py-1.5">
                      <input
                        type="checkbox"
                        className="accent-brand-600"
                        checked={checked}
                        disabled={applying || pending || creating || deleting}
                        onChange={() => {
                          setDraft((prev) =>
                            checked ? prev.filter((id) => id !== label.id) : [...prev, label.id],
                          );
                        }}
                      />
                      <LabelChip label={label} />
                    </label>
                    {canDelete ? (
                      <button
                        type="button"
                        aria-label={t("labelDeleteNamed", { name: label.name })}
                        disabled={applying || pending || creating || deleting}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-neutral-500 hover:text-danger disabled:opacity-50"
                        onClick={() => {
                          setDeleteError(null);
                          setPendingDelete(label);
                        }}
                      >
                        <Trash2 size={14} strokeWidth={2} aria-hidden />
                      </button>
                    ) : null}
                  </li>
                );
              })
            )}
          </ul>

          {canCreate ? (
            <div className="space-y-2 border-t border-neutral-200 p-2">
              <p className="text-caption font-medium text-neutral-700">{t("labelCreateTitle")}</p>
              <label htmlFor="label-create-name" className="sr-only">
                {t("labelCreateNamePlaceholder")}
              </label>
              <input
                id="label-create-name"
                type="text"
                value={createName}
                maxLength={80}
                autoComplete="off"
                placeholder={t("labelCreateNamePlaceholder")}
                disabled={creating || applying || pending}
                onChange={(e) => setCreateName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void create();
                  }
                }}
                className="field w-full px-3 py-1.5 placeholder:text-neutral-500"
              />
              <div
                role="group"
                aria-label={t("labelCreateColor")}
                className="flex flex-wrap gap-1.5"
              >
                {LABEL_COLOR_PALETTE.map((color) => {
                  const selected = createColor === color;
                  return (
                    <button
                      key={color}
                      type="button"
                      aria-label={color}
                      aria-pressed={selected}
                      disabled={creating || applying || pending}
                      className={`h-5 w-5 rounded-sm border ${
                        selected ? "border-neutral-900 ring-1 ring-neutral-900" : "border-neutral-200"
                      }`}
                      style={{ backgroundColor: color }}
                      onClick={() => setCreateColor(color)}
                    />
                  );
                })}
              </div>
              <button
                type="button"
                className="w-full border border-neutral-200 px-2 py-1 text-caption font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
                disabled={creating || applying || pending || !createName.trim()}
                onClick={() => {
                  void create();
                }}
              >
                {t("labelCreateSubmit")}
              </button>
              {createError ? (
                <p className="text-caption text-danger" role="alert">
                  {createError}
                </p>
              ) : null}
            </div>
          ) : null}

          {pendingDelete && canDelete ? (
            <div
              role="alertdialog"
              aria-labelledby="label-delete-confirm"
              className="space-y-2 border-t border-neutral-200 bg-neutral-50 p-2"
            >
              <p id="label-delete-confirm" className="text-caption text-neutral-800">
                {t("labelDeleteConfirm", {
                  name: pendingDelete.name,
                  count: usageCount(pendingDelete.id),
                })}
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className="px-2 py-1 text-caption text-neutral-600 hover:text-neutral-900"
                  disabled={deleting}
                  onClick={() => {
                    setPendingDelete(null);
                    setDeleteError(null);
                  }}
                >
                  {t("labelCancel")}
                </button>
                <button
                  type="button"
                  className="bg-danger px-3 py-1 text-caption font-medium text-white hover:opacity-90 disabled:opacity-50"
                  disabled={deleting || pending}
                  onClick={() => {
                    void confirmDelete();
                  }}
                >
                  {t("labelDeleteSubmit")}
                </button>
              </div>
              {deleteError ? (
                <p className="text-caption text-danger" role="alert">
                  {deleteError}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 border-t border-neutral-200 px-2 py-2">
            <button
              type="button"
              className="px-2 py-1 text-caption text-neutral-600 hover:text-neutral-900"
              disabled={applying || creating}
              onClick={closeWithoutCommit}
            >
              {t("labelCancel")}
            </button>
            <button
              type="button"
              className="bg-brand-500 px-3 py-1 text-caption font-medium text-white hover:bg-brand-600 disabled:opacity-50"
              disabled={applying || pending || creating || !dirty}
              onClick={() => {
                void apply();
              }}
            >
              {t("labelApply")}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
