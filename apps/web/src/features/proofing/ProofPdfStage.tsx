import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDocument, type PDFDocumentProxy } from "pdfjs-dist";
import type { NewAnnotation, ProofAnnotation } from "./api";
import { ProofAnnotationLayer, type Tool } from "./ProofAnnotationLayer";
import "./pdfSetup";

const RENDER_BUFFER = 1;

function PdfPageCanvas({
  doc,
  pageNumber,
  width,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [height, setHeight] = useState(0);

  useEffect(() => {
    if (width <= 0) return;
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;

    void doc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const scale = (width / base.width) * window.devicePixelRatio;
      const viewport = page.getViewport({ scale });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      setHeight((base.height * width) / base.width);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      void page.render({ canvasContext: ctx, viewport }).promise.catch(() => {
        /* cancelled */
      });
    });

    return () => {
      cancelled = true;
    };
  }, [doc, pageNumber, width]);

  return (
    <canvas
      ref={canvasRef}
      className="block w-full select-none bg-white"
      style={{ height: height > 0 ? `${height}px` : "auto" }}
      aria-hidden
    />
  );
}

/**
 * Multi-page PDF with lazy page rendering (visible ± buffer) and per-page overlays.
 */
export function ProofPdfStage({
  documentUrl,
  documentKey,
  filename,
  annotations,
  selectedId,
  scrollToSelected,
  focusPage,
  tool,
  zoom,
  loadFailed,
  saving,
  saveError,
  onSelect,
  onCancelTool,
  onCreate,
  onLoadError,
  onRetryLoad,
}: {
  documentUrl: string | null;
  documentKey: string;
  filename: string;
  annotations: ProofAnnotation[];
  selectedId: string | null;
  scrollToSelected: boolean;
  focusPage: number | null;
  tool: Tool;
  zoom: number;
  loadFailed: boolean;
  saving: boolean;
  saveError?: string;
  onSelect: (id: string | null) => void;
  onCancelTool: () => void;
  onCreate: (input: NewAnnotation) => Promise<boolean>;
  onLoadError: () => void;
  onRetryLoad: () => void;
}) {
  const { t } = useTranslation("proofing");
  const placing = tool !== "select";
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [containerWidth, setContainerWidth] = useState(0);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1]));
  const rootRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef(new Map<number, HTMLDivElement>());

  const layoutWidth = containerWidth > 0 ? containerWidth * zoom : 0;

  useLayoutEffect(() => {
    const node = rootRef.current?.parentElement;
    if (!node) return;
    const measure = () => {
      const w = node.clientWidth;
      if (w > 0) setContainerWidth(w);
    };
    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(node);
    return () => ro.disconnect();
  }, [loading, pdfDoc, numPages]);

  useEffect(() => {
    if (!documentUrl) return;
    let cancelled = false;
    setLoading(true);
    setNumPages(0);
    setPdfDoc(null);

    const task = getDocument({ url: documentUrl, withCredentials: false });
    void task.promise
      .then((doc) => {
        if (cancelled) {
          doc.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setLoading(false);
          onLoadError();
        }
      });

    return () => {
      cancelled = true;
      void task.destroy();
      setPdfDoc((prev) => {
        prev?.destroy();
        return null;
      });
    };
  }, [documentUrl, documentKey, onLoadError]);

  useEffect(() => {
    if (!focusPage) return;
    pageRefs.current.get(focusPage)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusPage, numPages]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || numPages === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.page);
            if (!page) continue;
            if (entry.isIntersecting) {
              for (let p = page - RENDER_BUFFER; p <= page + RENDER_BUFFER; p += 1) {
                if (p >= 1 && p <= numPages) next.add(p);
              }
            }
          }
          return next;
        });
      },
      { root, rootMargin: "200px 0px", threshold: 0.01 },
    );
    for (const node of pageRefs.current.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [numPages, layoutWidth, documentKey]);

  const registerPage = useCallback((page: number, node: HTMLDivElement | null) => {
    if (node) pageRefs.current.set(page, node);
    else pageRefs.current.delete(page);
  }, []);

  if (loadFailed) {
    return (
      <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 text-center">
        <p className="text-body text-neutral-700">{t("pdfFailed")}</p>
        <button
          type="button"
          className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-caption font-medium text-neutral-900 hover:bg-neutral-50"
          onClick={onRetryLoad}
        >
          {t("retry")}
        </button>
      </div>
    );
  }

  if (loading || !pdfDoc || numPages === 0) {
    return <p className="py-16 text-center text-caption text-neutral-500">{t("pdfLoading")}</p>;
  }

  return (
    <div ref={rootRef} className="mx-auto w-full space-y-4" style={{ width: layoutWidth > 0 ? `${layoutWidth}px` : undefined }}>
      {Array.from({ length: numPages }, (_, index) => {
        const pageNumber = index + 1;
        const pageAnnotations = annotations.filter((row) => row.page === pageNumber);
        const visible = visiblePages.has(pageNumber);
        return (
          <div
            key={pageNumber}
            ref={(node) => registerPage(pageNumber, node)}
            data-page={pageNumber}
            className="relative border border-neutral-200 bg-white shadow-sm"
          >
            <p className="border-b border-neutral-100 bg-neutral-50 px-2 py-1 text-caption text-neutral-600">
              {t("pdfPage", { page: pageNumber, total: numPages })}
            </p>
            <div className="relative">
              {visible && layoutWidth > 0 ? (
                <>
                  <PdfPageCanvas doc={pdfDoc} pageNumber={pageNumber} width={layoutWidth} />
                  <div className="absolute inset-0">
                    <ProofAnnotationLayer
                      page={pageNumber}
                      pageLabel={t("stage.labelPage", { name: filename, page: pageNumber })}
                      annotations={pageAnnotations}
                      selectedId={selectedId}
                      scrollToSelected={scrollToSelected}
                      tool={tool}
                      placing={placing}
                      saving={saving}
                      saveError={saveError}
                      onSelect={onSelect}
                      onCancelTool={onCancelTool}
                      onCreate={onCreate}
                    />
                  </div>
                </>
              ) : (
                <div className="flex min-h-[120px] items-center justify-center bg-neutral-50 text-caption text-neutral-400">
                  {t("pdfPagePlaceholder")}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
