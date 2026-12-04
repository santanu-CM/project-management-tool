/**
 * Fixed swatch grid for inline label creation.
 * Brand + semantic colors + cool neutrals - no free-form color wheel.
 */
export const LABEL_COLOR_PALETTE = [
  "#185ae8", // brand
  "#16803c", // success
  "#b45309", // warning
  "#dc2626", // danger
  "#0f766e", // info / teal
  "#0891b2", // cyan
  "#c2410c", // orange
  "#be185d", // rose
  "#64748b", // neutral-500
  "#334155", // neutral-700
] as const;

export type LabelPaletteColor = (typeof LABEL_COLOR_PALETTE)[number];

export const DEFAULT_LABEL_COLOR: LabelPaletteColor = "#185ae8";
