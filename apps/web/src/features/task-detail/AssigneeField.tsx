import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useDismiss } from "../shell/useDismiss";
import type { OrgMember } from "../board/api";
import { AssigneeAvatars } from "../board/AssigneeAvatars";
import { resolveAvatarPeople, UserAvatar } from "../board/UserAvatar";

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((id, i) => id === right[i]);
}

export function AssigneeField({
  assigneeUserIds,
  members,
  canWrite,
  pending,
  onApply,
}: {
  assigneeUserIds: string[];
  members: OrgMember[];
  canWrite: boolean;
  pending: boolean;
  onApply: (assigneeUserIds: string[]) => Promise<void>;
}) {
  const { t } = useTranslation("task");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<string[]>(assigneeUserIds);
  const [applying, setApplying] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const membersById = useMemo(
    () => new Map(members.map((m) => [m.userId, m])),
    [members],
  );
  const people = useMemo(
    () => resolveAvatarPeople(assigneeUserIds, membersById),
    [assigneeUserIds, membersById],
  );

  const closeWithoutCommit = useCallback(() => {
    setOpen(false);
    setQuery("");
    setDraft(assigneeUserIds);
  }, [assigneeUserIds]);

  useDismiss(open, closeWithoutCommit, rootRef);

  useEffect(() => {
    if (!open) {
      setDraft(assigneeUserIds);
    }
  }, [assigneeUserIds, open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return members;
    }
    return members.filter(
      (m) => m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q),
    );
  }, [members, query]);

  const dirty = !sameIds(draft, assigneeUserIds);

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
    } finally {
      setApplying(false);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <div className="flex flex-wrap items-center gap-1.5">
        <AssigneeAvatars people={people} unassignedLabel={t("unassigned")} />
        {canWrite ? (
          <button
            type="button"
            disabled={pending || applying}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={t("assigneeAdd")}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-neutral-300 text-neutral-500 hover:border-brand-500 hover:text-brand-500 disabled:opacity-50"
            onClick={() => {
              setDraft(assigneeUserIds);
              setQuery("");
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
          aria-label={t("assigneePickerTitle")}
          className="absolute left-0 z-30 mt-1 w-72 border border-neutral-200 bg-white shadow-sm"
        >
          <div className="border-b border-neutral-200 p-2">
            <label htmlFor="assignee-picker-search" className="sr-only">
              {t("assigneeSearchPlaceholder")}
            </label>
            <input
              id="assignee-picker-search"
              type="search"
              value={query}
              autoComplete="off"
              autoFocus
              placeholder={t("assigneeSearchPlaceholder")}
              onChange={(e) => setQuery(e.target.value)}
              className="field w-full px-3 py-1.5 placeholder:text-neutral-500"
            />
          </div>
          <ul className="max-h-48 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <li className="px-3 py-2 text-caption text-neutral-500">{t("assigneeSearchEmpty")}</li>
            ) : (
              filtered.map((member) => {
                const checked = draft.includes(member.userId);
                return (
                  <li key={member.userId}>
                    <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-neutral-50">
                      <input
                        type="checkbox"
                        className="accent-brand-600"
                        checked={checked}
                        disabled={applying || pending}
                        onChange={() => {
                          setDraft((prev) =>
                            checked
                              ? prev.filter((id) => id !== member.userId)
                              : [...prev, member.userId],
                          );
                        }}
                      />
                      <UserAvatar person={{ userId: member.userId, name: member.name }} />
                      <span className="min-w-0 flex-1 truncate text-body text-neutral-800">
                        {member.name}
                      </span>
                    </label>
                  </li>
                );
              })
            )}
          </ul>
          <div className="flex justify-end gap-2 border-t border-neutral-200 px-2 py-2">
            <button
              type="button"
              className="px-2 py-1 text-caption text-neutral-600 hover:text-neutral-900"
              disabled={applying}
              onClick={closeWithoutCommit}
            >
              {t("assigneeCancel")}
            </button>
            <button
              type="button"
              className="bg-brand-500 px-3 py-1 text-caption font-medium text-white hover:bg-brand-600 disabled:opacity-50"
              disabled={applying || pending || !dirty}
              onClick={() => {
                void apply();
              }}
            >
              {t("assigneeApply")}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
