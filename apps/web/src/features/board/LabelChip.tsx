import type { BoardLabel } from "./api";

/** Colored label chip used on board cards, table cells, and the task modal. */
export function LabelChip({
  label,
  className,
}: {
  label: Pick<BoardLabel, "name" | "color">;
  className?: string;
}) {
  return (
    <span
      className={`inline-block max-w-full truncate rounded-sm px-1.5 py-0.5 text-caption text-neutral-700 ${className ?? ""}`}
      style={{ backgroundColor: `${label.color}22`, borderLeft: `3px solid ${label.color}` }}
      title={label.name}
    >
      {label.name}
    </span>
  );
}
