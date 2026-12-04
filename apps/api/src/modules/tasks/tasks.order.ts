export function compactMove(orderedIds: string[], taskId: string, index: number): string[] {
  const without = orderedIds.filter((id) => id !== taskId);
  const clamped = Math.max(0, Math.min(index, without.length));
  without.splice(clamped, 0, taskId);
  return without;
}

export function isPermutation(actual: string[], expected: string[]): boolean {
  if (actual.length !== expected.length) {
    return false;
  }
  const remaining = new Set(expected);
  for (const id of actual) {
    if (!remaining.delete(id)) {
      return false;
    }
  }
  return remaining.size === 0;
}

/** Placement for board moves - resolved against the full sibling id list (post-lock). */
export type MovePlacement =
  | { place: "end" }
  | { afterTaskId: string | null }
  | { beforeTaskId: string };

export class MoveAnchorError extends Error {
  constructor(message = "Move anchor is not in the destination column sibling set") {
    super(message);
    this.name = "MoveAnchorError";
  }
}

/**
 * Resolve an absolute compact index from anchors against the full ordered
 * sibling list (including the moving task if it is already in that list).
 * `place:"end"` is always the true end of that full list, not a loaded window.
 */
export function resolveMoveIndex(
  orderedIds: string[],
  taskId: string,
  placement: MovePlacement,
): number {
  const without = orderedIds.filter((id) => id !== taskId);
  if ("place" in placement) {
    return without.length;
  }
  if ("afterTaskId" in placement) {
    if (placement.afterTaskId === null) {
      return 0;
    }
    const idx = without.indexOf(placement.afterTaskId);
    if (idx < 0) {
      throw new MoveAnchorError();
    }
    return idx + 1;
  }
  const idx = without.indexOf(placement.beforeTaskId);
  if (idx < 0) {
    throw new MoveAnchorError();
  }
  return idx;
}
