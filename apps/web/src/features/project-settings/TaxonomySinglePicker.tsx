import { useCallback, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LabelChip } from "../board/LabelChip";
import { DEFAULT_LABEL_COLOR, LABEL_COLOR_PALETTE } from "../task-detail/labelPalette";
import { useDismiss } from "../shell/useDismiss";

type Option = { id: string; name: string; color?: string };

/** Single-select search/scroll picker with optional inline create (LabelField pattern). */
export function TaxonomySinglePicker({
  selected,
  options,
  canWrite,
  canCreate,
  pending,
  noneLabel,
  searchPlaceholder,
  emptyLabel,
  createLabel,
  showColor,
  onSelect,
  onCreate,
}: {
  selected: Option | null;
  options: Option[];
  canWrite: boolean;
  canCreate: boolean;
  pending: boolean;
  noneLabel: string;
  searchPlaceholder: string;
  emptyLabel: string;
  createLabel: (name: string) => string;
  showColor: boolean;
  onSelect: (id: string | null) => Promise<void>;
  onCreate?: (input: { name: string; color: string }) => Promise<Option>;
}) {
  const { t } = useTranslation("projects");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [createName, setCreateName] = useState("");
  const [createColor, setCreateColor] = useState(DEFAULT_LABEL_COLOR);
  const [creating, setCreating] = useState(false);
  const [applying, setApplying] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setCreateName("");
  }, []);

  useDismiss(open, close, rootRef);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return options;
    }
    return options.filter((opt) => opt.name.toLowerCase().includes(q));
  }, [options, query]);

  const canInlineCreate =
    canCreate &&
    Boolean(onCreate) &&
    query.trim().length > 0 &&
    !options.some((opt) => opt.name.toLowerCase() === query.trim().toLowerCase());

  const pick = async (id: string | null) => {
    if (applying || pending) {
      return;
    }
    setApplying(true);
    try {
      await onSelect(id);
      close();
    } finally {
      setApplying(false);
    }
  };

  const create = async () => {
    if (!onCreate || !canInlineCreate || creating || pending) {
      return;
    }
    const name = query.trim() || createName.trim();
    if (!name) {
      return;
    }
    setCreating(true);
    try {
      const created = await onCreate({ name, color: createColor });
      await onSelect(created.id);
      close();
    } finally {
      setCreating(false);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={!canWrite || pending || applying}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex min-h-9 w-full items-center gap-2 border border-neutral-200 px-3 py-1.5 text-left text-body hover:border-neutral-300 disabled:cursor-default disabled:bg-neutral-50"
        onClick={() => {
          if (!canWrite) {
            return;
          }
          setOpen((v) => !v);
          setQuery("");
        }}
      >
        {selected ? (
          showColor && selected.color ? (
            <LabelChip label={{ name: selected.name, color: selected.color }} />
          ) : (
            <span className="text-neutral-900">{selected.name}</span>
          )
        ) : (
          <span className="text-neutral-500">{noneLabel}</span>
        )}
      </button>

      {open && canWrite ? (
        <div
          role="listbox"
          className="absolute left-0 z-40 mt-1 w-full min-w-64 border border-neutral-200 bg-white shadow-sm"
        >
          <div className="border-b border-neutral-200 p-2">
            <input
              type="search"
              value={query}
              autoComplete="off"
              autoFocus
              placeholder={searchPlaceholder}
              onChange={(e) => {
                setQuery(e.target.value);
                setCreateName(e.target.value);
              }}
              className="field w-full px-3 py-1.5 placeholder:text-neutral-500"
            />
          </div>
          <ul className="max-h-48 overflow-y-auto py-1">
            <li>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-caption text-neutral-600 hover:bg-neutral-50"
                disabled={applying || pending}
                onClick={() => {
                  void pick(null);
                }}
              >
                {noneLabel}
              </button>
            </li>
            {filtered.length === 0 && !canInlineCreate ? (
              <li className="px-3 py-2 text-caption text-neutral-500">{emptyLabel}</li>
            ) : (
              filtered.map((opt) => (
                <li key={opt.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected?.id === opt.id}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-neutral-50"
                    disabled={applying || pending}
                    onClick={() => {
                      void pick(opt.id);
                    }}
                  >
                    {showColor && opt.color ? (
                      <LabelChip label={{ name: opt.name, color: opt.color }} />
                    ) : (
                      <span className="text-body text-neutral-800">{opt.name}</span>
                    )}
                  </button>
                </li>
              ))
            )}
          </ul>
          {canInlineCreate ? (
            <div className="border-t border-neutral-200 p-2">
              {showColor ? (
                <div className="mb-2 flex flex-wrap gap-1">
                  {LABEL_COLOR_PALETTE.map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={color}
                      className={`h-5 w-5 rounded-sm border ${
                        createColor === color ? "border-neutral-900" : "border-transparent"
                      }`}
                      style={{ backgroundColor: color }}
                      onClick={() => setCreateColor(color)}
                    />
                  ))}
                </div>
              ) : null}
              <button
                type="button"
                className="inline-flex items-center gap-1 text-caption font-medium text-brand-500 hover:text-brand-600 disabled:opacity-50"
                disabled={creating || pending}
                onClick={() => {
                  void create();
                }}
              >
                <Plus size={14} aria-hidden />
                {createLabel(query.trim())}
              </button>
            </div>
          ) : null}
          <div className="border-t border-neutral-200 px-2 py-2 text-right">
            <button
              type="button"
              className="px-2 py-1 text-caption text-neutral-600 hover:text-neutral-900"
              onClick={close}
            >
              {t("settings.cancel")}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
