import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "./OrgContext";
import { useDismiss } from "./useDismiss";

export function OrgSwitcher() {
  const { t } = useTranslation("common");
  const { ready, organizations, current, setOrgId } = useOrg();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef);

  const label = current?.name ?? (ready ? t("orgSwitcherPlaceholder") : t("loading"));
  const canOpen = organizations.length > 0;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("orgSwitcherLabel")}
        disabled={!canOpen}
        onClick={() => setOpen((value) => !value)}
        className="max-w-48 truncate border border-neutral-200 bg-white px-3 py-1.5 text-left text-label font-medium text-neutral-900 hover:bg-neutral-50 disabled:text-neutral-500"
      >
        {label}
      </button>
      {open ? (
        <ul
          role="listbox"
          className="absolute left-0 z-20 mt-1 min-w-48 border border-neutral-200 bg-white py-1"
        >
          {organizations.map((org) => {
            const selected = org.id === current?.id;
            return (
              <li key={org.id} role="option" aria-selected={selected}>
                <button
                  type="button"
                  className={`block w-full px-3 py-2 text-left text-body hover:bg-neutral-50 ${
                    selected ? "bg-brand-50 font-medium text-brand-500" : "text-neutral-900"
                  }`}
                  onClick={() => {
                    setOrgId(org.id);
                    setOpen(false);
                  }}
                >
                  {org.name}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
