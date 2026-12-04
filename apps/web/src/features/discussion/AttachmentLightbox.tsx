import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import type { DiscussionAttachment } from "./api";
import { formatBytes, isUrlFresh, lightboxTarget } from "./attachmentHelpers";

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

export type UrlEntry = { url: string; expiresAt: string };

/**
 * Full-screen viewer for one message's images. Arrow keys / Home / End move,
 * Escape and a click on the backdrop close, Tab stays inside the dialog.
 * Focus return is the caller's job (it knows which thumbnail to go back to).
 */
export function AttachmentLightbox({
  images,
  index,
  onIndexChange,
  onClose,
  entryFor,
  refresh,
  onDownload,
}: {
  images: DiscussionAttachment[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  entryFor: (id: string) => UrlEntry | undefined;
  /** Resolves once the URL refetch settles, whether or not it succeeded. */
  refresh: () => Promise<void>;
  /** Omit to hide the Download button. */
  onDownload?: (attachment: DiscussionAttachment) => Promise<void>;
}) {
  const { t, i18n } = useTranslation("discussion");
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [failures, setFailures] = useState<Record<string, number>>({});
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const current = images[index];
  const entry = current ? entryFor(current.id) : undefined;
  const fresh = isUrlFresh(entry?.expiresAt, Date.now());
  const url = fresh ? entry!.url : undefined;
  const failCount = current ? (failures[current.id] ?? 0) : 0;

  // Presigned URLs expire; ask for a new batch (once per stale or missing URL) instead of
  // showing a dead link, and stop showing "loading" once that request settles without help.
  const urlKey = entry?.url ?? `missing:${current?.id ?? ""}`;
  const [requestedFor, setRequestedFor] = useState<string | null>(null);
  const [settledFor, setSettledFor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const refreshDidNotHelp = settledFor === urlKey && (!url || failCount >= 1);
  const failed = Boolean(current) && (failCount >= 2 || refreshDidNotHelp);

  const requestUrl = useCallback(
    (key: string) => {
      setRequestedFor(key);
      setSettledFor(null);
      void refresh().finally(() => setSettledFor(key));
    },
    [refresh],
  );

  useEffect(() => {
    closeRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    if (current && !fresh && requestedFor !== urlKey) requestUrl(urlKey);
  }, [current, fresh, requestedFor, urlKey, requestUrl]);

  useEffect(() => {
    setDownloadError(false);
  }, [index]);

  if (!current) return null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      const nodes = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      if (nodes.length === 0) {
        event.preventDefault();
        return;
      }
      const first = nodes[0]!;
      const last = nodes[nodes.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialogRef.current?.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    const next = lightboxTarget(index, images.length, event.key);
    if (next !== null) {
      event.preventDefault();
      onIndexChange(next);
    }
  };

  const closeOnBackdrop = (event: MouseEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  const download = () => {
    if (!onDownload || downloading) return;
    setDownloading(true);
    setDownloadError(false);
    onDownload(current)
      .catch(() => setDownloadError(true))
      .finally(() => setDownloading(false));
  };

  const markFailed = () => {
    const count = failCount + 1;
    setFailures((prev) => ({ ...prev, [current.id]: count }));
    if (count === 1) requestUrl(urlKey);
  };

  const retry = () => {
    // The Retry button unmounts; keep focus inside the dialog so its key handling still works.
    closeRef.current?.focus();
    setFailures((prev) => ({ ...prev, [current.id]: 0 }));
    setAttempt((n) => n + 1);
    requestUrl(urlKey);
  };

  const many = images.length > 1;
  const navButton =
    "absolute top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-neutral-900 shadow-sm hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white aria-disabled:cursor-default aria-disabled:opacity-30";

  return createPortal(
    <div data-overlay-root className="fixed inset-0 z-50 bg-neutral-950/90" onClick={closeOnBackdrop}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="flex h-full w-full flex-col outline-none"
        onKeyDown={onKeyDown}
      >
        <div className="flex shrink-0 items-center gap-3 px-4 py-3 text-white">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-label font-medium" title={current.originalFilename}>
              {current.originalFilename}
            </h2>
            <p className="text-caption text-neutral-300">
              {many
                ? t("attachments.lightbox.position", { current: index + 1, total: images.length })
                : null}
              {many ? " · " : null}
              {formatBytes(current.byteSize, i18n.language)}
            </p>
          </div>
          {onDownload ? (
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1.5 rounded px-2.5 py-1.5 text-caption font-medium text-white hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white aria-disabled:opacity-50"
              aria-label={t("attachments.download", { name: current.originalFilename })}
              aria-disabled={downloading}
              onClick={download}
            >
              <Download className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">{t("attachments.downloadShort")}</span>
            </button>
          ) : null}
          <button
            ref={closeRef}
            type="button"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded text-white hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white"
            aria-label={t("attachments.lightbox.close")}
            onClick={onClose}
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
        {downloadError ? (
          <p role="alert" className="shrink-0 px-4 pb-2 text-caption text-red-300">
            {t("attachments.downloadFailed")}
          </p>
        ) : null}
        <div
          className="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-6 sm:px-16"
          onClick={closeOnBackdrop}
        >
          {many ? (
            <button
              type="button"
              className={`${navButton} left-2 sm:left-4`}
              aria-label={t("attachments.lightbox.previous")}
              aria-disabled={index === 0}
              onClick={() => {
                if (index > 0) onIndexChange(index - 1);
              }}
            >
              <ChevronLeft className="h-6 w-6" aria-hidden />
            </button>
          ) : null}
          {failed ? (
            <div className="flex flex-col items-center gap-3 text-center text-white">
              <p>{t("attachments.lightbox.failed")}</p>
              <button
                type="button"
                className="rounded border border-white/40 px-3 py-1.5 text-caption font-medium hover:bg-white/10"
                onClick={retry}
              >
                {t("attachments.lightbox.retry")}
              </button>
            </div>
          ) : url ? (
            <>
              <img
                key={`${url}#${attempt}`}
                src={url}
                alt={current.originalFilename}
                className={`max-h-full max-w-full object-contain ${loadedUrl === url ? "" : "opacity-0"}`}
                onLoad={() => {
                  setLoadedUrl(url);
                  setFailures((prev) => (prev[current.id] ? { ...prev, [current.id]: 0 } : prev));
                }}
                onError={markFailed}
              />
              {loadedUrl !== url ? (
                <p className="pointer-events-none absolute text-caption text-neutral-300">
                  {t("attachments.lightbox.loading")}
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-caption text-neutral-300">{t("attachments.lightbox.loading")}</p>
          )}
          {many ? (
            <button
              type="button"
              className={`${navButton} right-2 sm:right-4`}
              aria-label={t("attachments.lightbox.next")}
              aria-disabled={index === images.length - 1}
              onClick={() => {
                if (index < images.length - 1) onIndexChange(index + 1);
              }}
            >
              <ChevronRight className="h-6 w-6" aria-hidden />
            </button>
          ) : null}
        </div>
        <p className="sr-only" aria-live="polite">
          {many
            ? t("attachments.lightbox.announce", {
                name: current.originalFilename,
                current: index + 1,
                total: images.length,
              })
            : current.originalFilename}
        </p>
      </div>
    </div>,
    document.body,
  );
}
