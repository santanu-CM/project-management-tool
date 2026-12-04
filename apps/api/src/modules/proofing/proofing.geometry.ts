import type { AnnotationGeometry } from "./proofing.repository.js";

/** Matches the 1e-6 slack in the `proof_annotations_geometry_check` constraint. */
const EDGE_SLACK = 1e-6;

export function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Validates and rounds client geometry. Returns null when it cannot be stored:
 * coordinates outside 0–1, a rect that leaves the page or has no area, a pin
 * with a size, or a page other than 1 on a single-page (image) file.
 */
export function normalizeGeometry(
  input: { kind: "pin" | "rect"; page?: number; x: number; y: number; width?: number; height?: number },
  options: { maxPage: number },
): AnnotationGeometry | null {
  const page = input.page ?? 1;
  if (!Number.isInteger(page) || page < 1 || page > options.maxPage) {
    return null;
  }
  const x = round6(input.x);
  const y = round6(input.y);
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    return null;
  }
  if (input.kind === "pin") {
    if ((input.width ?? 0) !== 0 || (input.height ?? 0) !== 0) {
      return null;
    }
    return { kind: "pin", page, x, y, width: 0, height: 0 };
  }
  const width = round6(input.width ?? 0);
  const height = round6(input.height ?? 0);
  if (width <= 0 || height <= 0) {
    return null;
  }
  if (x + width > 1 + EDGE_SLACK || y + height > 1 + EDGE_SLACK) {
    return null;
  }
  return { kind: "rect", page, x, y, width, height };
}
