import { useCallback, useRef, useState, type ReactNode } from "react";
import { MoreVertical, type LucideIcon } from "lucide-react";
import { useDismiss } from "./useDismiss";

export type ActionsMenuItem = {
  id: string;
  label: string;
  icon?: LucideIcon;
  danger?: boolean;
  onSelect: () => void;
};

export function ActionsMenu({
  label,
  items,
  disabled,
  className,
}: {
  label: string;
  items: ActionsMenuItem[];
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef);

  if (items.length === 0) {
    return null;
  }

  return (
    <div
      ref={rootRef}
      className={`relative ${className ?? ""}`}
      onClick={(event) => {
        event.stopPropagation();
      }}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
    >
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        disabled={disabled}
        className="inline-flex h-7 w-7 items-center justify-center text-neutral-500 hover:text-neutral-900 disabled:opacity-50"
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        <MoreVertical size={16} strokeWidth={2} />
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 z-20 mt-1 min-w-36 border border-neutral-200 bg-white py-1">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-caption hover:bg-neutral-50 ${
                  item.danger ? "text-danger" : "text-neutral-900"
                }`}
                onClick={(event) => {
                  event.stopPropagation();
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {Icon ? <Icon size={14} strokeWidth={2} aria-hidden /> : null}
                {item.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function ActionsMenuSlot({ children }: { children: ReactNode }) {
  return <div className="ml-auto shrink-0">{children}</div>;
}
