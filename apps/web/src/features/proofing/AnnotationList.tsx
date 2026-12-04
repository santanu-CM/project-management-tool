import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Trash2 } from "lucide-react";
import { ActionsMenu } from "../shell/ActionsMenu";
import { formatInstant } from "../task-detail/files";
import type { ProofAnnotation, ProofPermissions } from "./api";
import { canDeleteAnnotation, canEditAnnotation, canResolveAnnotation } from "./proofHelpers";

function AnnotationItem({
  row,
  selected,
  scrollIntoView,
  userId,
  permissions,
  timeZone,
  busy,
  onSelect,
  onSaveBody,
  onResolve,
  onDelete,
  showPageNumbers,
}: {
  row: ProofAnnotation;
  selected: boolean;
  scrollIntoView: boolean;
  showPageNumbers: boolean;
  userId: string | null;
  permissions: ProofPermissions | undefined;
  timeZone: string;
  busy: boolean;
  onSelect: () => void;
  onSaveBody: (body: string) => Promise<boolean>;
  onResolve: (resolved: boolean) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation("proofing");
  const itemRef = useRef<HTMLLIElement>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(row.body);
  const resolved = row.resolvedAt !== null;
  const canEdit = canEditAnnotation(row, userId);
  const canDelete = canDeleteAnnotation(row, userId, permissions);
  const canResolve = canResolveAnnotation(row, userId, permissions);

  useEffect(() => {
    if (selected && scrollIntoView) itemRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected, scrollIntoView]);

  const menuItems = [
    ...(canEdit
      ? [
          {
            id: "edit",
            label: t("sidebar.edit"),
            icon: Pencil,
            onSelect: () => {
              setDraft(row.body);
              setEditing(true);
            },
          },
        ]
      : []),
    ...(canDelete
      ? [{ id: "delete", label: t("sidebar.delete"), icon: Trash2, danger: true, onSelect: onDelete }]
      : []),
  ];

  return (
    <li
      ref={itemRef}
      className={`relative border-b border-neutral-100 px-4 py-3 ${selected ? "bg-brand-50" : ""} ${resolved ? "opacity-75" : ""}`}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          aria-pressed={selected}
          className="flex min-w-0 flex-1 items-start gap-2 rounded text-left focus-visible:outline-2 focus-visible:outline-brand-500"
          onClick={onSelect}
        >
          <span
            aria-hidden
            className={`mt-0.5 flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-1 text-caption font-semibold text-white ${
              resolved ? "bg-neutral-500" : "bg-brand-500"
            }`}
          >
            {row.number}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-label font-medium text-neutral-900">
              <span className="sr-only">#{row.number} </span>
              {row.author.name}
            </span>
            <span className="block text-caption text-neutral-500">
              {formatInstant(row.createdAt, timeZone)} ·{" "}
              {row.kind === "pin" ? t("sidebar.kindPin") : t("sidebar.kindBox")}
              {showPageNumbers ? ` · ${t("sidebar.page", { page: row.page })}` : ""}
              {row.updatedAt !== row.createdAt && !resolved ? ` · ${t("sidebar.edited")}` : ""}
            </span>
          </span>
        </button>
        {menuItems.length > 0 && !editing ? (
          <ActionsMenu
            label={t("sidebar.actions", { number: row.number })}
            items={menuItems}
            disabled={busy}
          />
        ) : null}
      </div>
      {editing ? (
        <div className="mt-2 pl-8">
          <textarea
            value={draft}
            maxLength={5000}
            rows={3}
            aria-label={t("sidebar.edit")}
            className="w-full resize-y rounded border border-neutral-300 px-2 py-1.5 text-body focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setEditing(false);
              }
            }}
          />
          <div className="mt-1 flex justify-end gap-2">
            <button
              type="button"
              className="rounded px-2.5 py-1 text-caption font-medium text-neutral-700 hover:bg-neutral-100"
              onClick={() => setEditing(false)}
            >
              {t("sidebar.cancel")}
            </button>
            <button
              type="button"
              disabled={busy || draft.trim().length === 0}
              className="rounded bg-brand-500 px-2.5 py-1 text-caption font-medium text-white hover:bg-brand-600 disabled:bg-neutral-300"
              onClick={() => {
                void onSaveBody(draft.trim()).then((ok) => {
                  if (ok) setEditing(false);
                });
              }}
            >
              {t("sidebar.save")}
            </button>
          </div>
        </div>
      ) : (
        <p className="mt-1 whitespace-pre-wrap break-words pl-8 text-body text-neutral-800">{row.body}</p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2 pl-8">
        {resolved && row.resolvedBy ? (
          <span className="text-caption text-neutral-500">
            {t("sidebar.resolvedBy", { name: row.resolvedBy.name })}
          </span>
        ) : null}
        {canResolve ? (
          <button
            type="button"
            disabled={busy}
            className="ml-auto rounded border border-neutral-300 px-2 py-0.5 text-caption font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
            onClick={() => onResolve(!resolved)}
          >
            {resolved ? t("sidebar.reopen") : t("sidebar.resolve")}
          </button>
        ) : null}
      </div>
    </li>
  );
}

export function AnnotationList({
  annotations,
  totalCount,
  selectedId,
  scrollToSelected,
  userId,
  permissions,
  timeZone,
  busy,
  error,
  onSelect,
  onSaveBody,
  onResolve,
  onDelete,
  showPageNumbers = false,
}: {
  annotations: ProofAnnotation[];
  totalCount: number;
  selectedId: string | null;
  scrollToSelected: boolean;
  showPageNumbers?: boolean;
  userId: string | null;
  permissions: ProofPermissions | undefined;
  timeZone: string;
  busy: boolean;
  error?: string;
  onSelect: (id: string) => void;
  onSaveBody: (row: ProofAnnotation, body: string) => Promise<boolean>;
  onResolve: (row: ProofAnnotation, resolved: boolean) => void;
  onDelete: (row: ProofAnnotation) => void;
}) {
  const { t } = useTranslation("proofing");
  const empty =
    totalCount === 0
      ? permissions?.canAnnotate
        ? t("sidebar.emptyCanAnnotate")
        : t("sidebar.empty")
      : annotations.length === 0
        ? t("sidebar.allResolved")
        : null;

  return (
    <section aria-labelledby="proof-annotations-title" className="flex min-h-0 flex-col">
      <h2 id="proof-annotations-title" className="border-b border-neutral-200 px-4 py-3 text-label font-medium text-neutral-900">
        {t("sidebar.title")}
      </h2>
      {error ? (
        <p role="alert" className="border-b border-neutral-100 px-4 py-2 text-caption text-danger">
          {error}
        </p>
      ) : null}
      {empty ? (
        <p className="px-4 py-6 text-caption text-neutral-500">{empty}</p>
      ) : (
        <ul>
          {annotations.map((row) => (
            <AnnotationItem
              key={row.id}
              row={row}
              selected={row.id === selectedId}
              scrollIntoView={scrollToSelected}
              showPageNumbers={showPageNumbers}
              userId={userId}
              permissions={permissions}
              timeZone={timeZone}
              busy={busy}
              onSelect={() => onSelect(row.id)}
              onSaveBody={(body) => onSaveBody(row, body)}
              onResolve={(resolved) => onResolve(row, resolved)}
              onDelete={() => onDelete(row)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
