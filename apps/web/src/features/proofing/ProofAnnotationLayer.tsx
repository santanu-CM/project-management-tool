import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type { AnnotationKind, NewAnnotation, ProofAnnotation } from "./api";
import { boxFromCorners, moveCursor, pointFromClient, popoverSide, type Box, type Point } from "./proofHelpers";

export type Tool = "select" | AnnotationKind;
type Draft = { kind: AnnotationKind } & Box;

const FOCUSABLE = 'button:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const CENTER: Point = { x: 0.5, y: 0.5 };

function pct(value: number) {
  return `${value * 100}%`;
}

function markerLabel(t: (key: string, values?: Record<string, unknown>) => string, row: ProofAnnotation) {
  return t(row.resolvedAt ? "stage.markerResolved" : "stage.marker", {
    number: row.number,
    author: row.author.name,
  });
}

function Composer({
  draft,
  saving,
  error,
  onSave,
  onCancel,
}: {
  draft: Draft;
  saving: boolean;
  error?: string;
  onSave: (body: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("proofing");
  const titleId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState("");
  const anchor = draft.kind === "pin" ? { x: draft.x, y: draft.y } : { x: draft.x, y: draft.y + draft.height };
  const side = popoverSide(anchor);

  useEffect(() => {
    textRef.current?.focus({ preventScroll: true });
    rootRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  const submit = () => {
    const trimmed = body.trim();
    if (trimmed && !saving) onSave(trimmed);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === "Tab") {
      const nodes = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      if (nodes.length === 0) return;
      const first = nodes[0]!;
      const last = nodes[nodes.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-labelledby={titleId}
      className="absolute z-30 w-72 max-w-[calc(100vw-2rem)] rounded border border-neutral-200 bg-white p-3 shadow-lg"
      style={{
        ...(side === "right" ? { left: pct(anchor.x) } : { right: pct(1 - anchor.x) }),
        top: `calc(${pct(anchor.y)} + 12px)`,
      }}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <h2 id={titleId} className="text-label font-medium text-neutral-900">
        {draft.kind === "pin" ? t("composer.titlePin") : t("composer.titleBox")}
      </h2>
      <textarea
        ref={textRef}
        value={body}
        maxLength={5000}
        rows={3}
        aria-label={t("composer.placeholder")}
        placeholder={t("composer.placeholder")}
        className="mt-2 w-full resize-y rounded border border-neutral-300 px-2 py-1.5 text-body text-neutral-900 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
        onChange={(event) => setBody(event.target.value)}
      />
      {error ? (
        <p role="alert" className="mt-1 text-caption text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-2 flex justify-end gap-2">
        <button
          type="button"
          className="rounded px-2.5 py-1.5 text-caption font-medium text-neutral-700 hover:bg-neutral-100"
          onClick={onCancel}
        >
          {t("composer.cancel")}
        </button>
        <button
          type="button"
          disabled={saving || body.trim().length === 0}
          className="rounded bg-brand-500 px-2.5 py-1.5 text-caption font-medium text-white hover:bg-brand-600 disabled:bg-neutral-300"
          onClick={submit}
        >
          {saving ? t("composer.saving") : t("composer.save")}
        </button>
      </div>
    </div>
  );
}

/**
 * Normalized 0–1 overlay for one page (image page 1 or a PDF sheet).
 */
export function ProofAnnotationLayer({
  page,
  pageLabel,
  annotations,
  selectedId,
  scrollToSelected,
  tool,
  placing,
  saving,
  saveError,
  onSelect,
  onCancelTool,
  onCreate,
}: {
  page: number;
  pageLabel: string;
  annotations: ProofAnnotation[];
  selectedId: string | null;
  scrollToSelected: boolean;
  tool: Tool;
  placing: boolean;
  saving: boolean;
  saveError?: string;
  onSelect: (id: string | null) => void;
  onCancelTool: () => void;
  onCreate: (input: NewAnnotation) => Promise<boolean>;
}) {
  const { t } = useTranslation("proofing");
  const helpId = useId();
  const overlayRef = useRef<HTMLDivElement>(null);
  const markerRefs = useRef(new Map<string, HTMLButtonElement>());
  const [drag, setDrag] = useState<{ start: Point; current: Point; pointerId: number } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [anchor, setAnchor] = useState<Point | null>(null);

  useEffect(() => {
    setDrag(null);
    setAnchor(null);
    setCursor(null);
    if (!placing) setDraft(null);
    if (placing) overlayRef.current?.focus({ preventScroll: true });
  }, [tool, placing, page]);

  useEffect(() => {
    if (!selectedId || !scrollToSelected) return;
    markerRefs.current.get(selectedId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId, scrollToSelected]);

  const pointFor = (event: PointerEvent<HTMLDivElement>) =>
    pointFromClient(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (draft) return;
    if (!placing) {
      onSelect(null);
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = pointFor(event);
    setDrag({ start: point, current: point, pointerId: event.pointerId });
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDrag({ ...drag, current: pointFor(event) });
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const end = pointFor(event);
    setDrag(null);
    if (tool === "pin") {
      setDraft({ kind: "pin", x: end.x, y: end.y, width: 0, height: 0 });
    } else if (tool === "rect") {
      const box = boxFromCorners(drag.start, end);
      if (box) setDraft({ kind: "rect", ...box });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!placing || draft) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (anchor) setAnchor(null);
      else onCancelTool();
      return;
    }
    const moved = moveCursor(cursor ?? CENTER, event.key, event.shiftKey);
    if (moved) {
      event.preventDefault();
      setCursor(moved);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const at = cursor ?? CENTER;
      if (tool === "pin") {
        setDraft({ kind: "pin", x: at.x, y: at.y, width: 0, height: 0 });
      } else if (!anchor) {
        setAnchor(at);
      } else {
        const box = boxFromCorners(anchor, at);
        setAnchor(null);
        if (box) setDraft({ kind: "rect", ...box });
      }
    }
  };

  const save = async (body: string) => {
    if (!draft) return;
    const base =
      draft.kind === "pin"
        ? { kind: "pin" as const, x: draft.x, y: draft.y, body }
        : {
            kind: "rect" as const,
            x: draft.x,
            y: draft.y,
            width: draft.width,
            height: draft.height,
            body,
          };
    const payload: NewAnnotation = page > 1 ? { ...base, page } : base;
    const ok = await onCreate(payload);
    if (ok) setDraft(null);
  };

  const cancelDraft = () => {
    setDraft(null);
    overlayRef.current?.focus({ preventScroll: true });
  };

  const preview = drag && tool === "rect" ? boxFromCorners(drag.start, drag.current) : null;

  return (
    <>
      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
        {annotations
          .filter((row) => row.kind === "rect")
          .map((row) => {
            const selected = row.id === selectedId;
            const resolved = row.resolvedAt !== null;
            return (
              <rect
                key={row.id}
                x={pct(row.x)}
                y={pct(row.y)}
                width={pct(row.width)}
                height={pct(row.height)}
                className={
                  resolved
                    ? "fill-neutral-500/10 stroke-neutral-500"
                    : selected
                      ? "fill-brand-500/20 stroke-brand-700"
                      : "fill-brand-500/10 stroke-brand-500"
                }
                strokeWidth={selected ? 3 : 2}
                strokeDasharray={resolved ? "4 3" : undefined}
              />
            );
          })}
        {preview ? (
          <rect
            x={pct(preview.x)}
            y={pct(preview.y)}
            width={pct(preview.width)}
            height={pct(preview.height)}
            className="fill-brand-500/10 stroke-brand-500"
            strokeWidth={2}
            strokeDasharray="6 4"
          />
        ) : null}
        {draft?.kind === "rect" ? (
          <rect
            x={pct(draft.x)}
            y={pct(draft.y)}
            width={pct(draft.width)}
            height={pct(draft.height)}
            className="fill-brand-500/20 stroke-brand-700"
            strokeWidth={2}
          />
        ) : null}
        {placing && cursor ? (
          <g>
            <line x1={pct(cursor.x)} x2={pct(cursor.x)} y1="0" y2="100%" className="stroke-brand-500/60" strokeWidth={1} />
            <line y1={pct(cursor.y)} y2={pct(cursor.y)} x1="0" x2="100%" className="stroke-brand-500/60" strokeWidth={1} />
          </g>
        ) : null}
        {placing && anchor && cursor ? (
          (() => {
            const box = boxFromCorners(anchor, cursor);
            return box ? (
              <rect
                x={pct(box.x)}
                y={pct(box.y)}
                width={pct(box.width)}
                height={pct(box.height)}
                className="fill-brand-500/10 stroke-brand-500"
                strokeWidth={2}
                strokeDasharray="6 4"
              />
            ) : null;
          })()
        ) : null}
      </svg>
      <div
        ref={overlayRef}
        role={placing ? "application" : undefined}
        aria-label={placing ? pageLabel : undefined}
        aria-describedby={placing ? helpId : undefined}
        tabIndex={placing ? 0 : -1}
        className={`absolute inset-0 touch-none outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
          placing ? "cursor-crosshair" : ""
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={onKeyDown}
      />
      {placing ? (
        <p id={helpId} className="sr-only">
          {tool === "pin" ? t("stage.placeHelpPin") : t("stage.placeHelpBox")}
          {anchor ? ` ${t("stage.boxFirstCorner")}` : ""}
        </p>
      ) : null}
      {annotations.map((row) => {
        const selected = row.id === selectedId;
        const resolved = row.resolvedAt !== null;
        return (
          <button
            key={row.id}
            ref={(node) => {
              if (node) markerRefs.current.set(row.id, node);
              else markerRefs.current.delete(row.id);
            }}
            type="button"
            aria-label={markerLabel(t, row)}
            aria-pressed={selected}
            className={`absolute z-10 flex h-7 min-w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white px-1 text-caption font-semibold shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 ${
              resolved
                ? "bg-neutral-500 text-white"
                : selected
                  ? "bg-brand-700 text-white ring-2 ring-brand-400"
                  : "bg-brand-500 text-white hover:bg-brand-600"
            }`}
            style={{ left: pct(row.x), top: pct(row.y) }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => onSelect(row.id)}
          >
            {row.number}
          </button>
        );
      })}
      {draft?.kind === "pin" ? (
        <span
          aria-hidden
          className="absolute z-10 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-brand-700 shadow"
          style={{ left: pct(draft.x), top: pct(draft.y) }}
        />
      ) : null}
      {draft ? (
        <Composer draft={draft} saving={saving} error={saveError} onSave={(body) => void save(body)} onCancel={cancelDraft} />
      ) : null}
    </>
  );
}
