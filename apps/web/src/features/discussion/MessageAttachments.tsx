import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Download, ImageOff, MapPin, Paperclip, Trash2, Undo2, X } from "lucide-react";
import { Link } from "react-router-dom";
import { isTaskFileProofable } from "../proofing/proofHelpers";
import { ApiError } from "../../lib/api";
import { ALLOWED_ATTACHMENT_TYPES, isImageAttachmentType } from "../task-detail/files";
import { attachmentTypeIcon } from "../task-detail/fileIcons";
import {
  deleteAttachment,
  downloadAttachment,
  getAttachmentUrls,
  uploadDiscussionFile,
  type DiscussionAttachment,
} from "./api";
import {
  checkDiscussionFile,
  formatBytes,
  hasDraggedFiles,
  imageIdBatches,
  remainingAttachmentSlots,
  type DraftState,
} from "./attachmentHelpers";
import { AttachmentLightbox, type UrlEntry } from "./AttachmentLightbox";

/** i18n key for attachment-specific API failures; null means use the caller's generic label. */
export function attachmentErrorKey(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  switch (error.code) {
    case "DISCUSSION_ATTACHMENT_INVALID":
      return "errors.attachmentInvalid";
    case "DISCUSSION_ATTACHMENT_LIMIT":
      return "errors.attachmentLimit";
    case "DISCUSSION_MESSAGE_EMPTY":
      return "errors.messageEmpty";
    case "DISCUSSION_ATTACHMENT_NOT_FOUND":
      return "errors.attachmentNotFound";
    default:
      return null;
  }
}

export type AttachmentApi = {
  upload: (file: File, contentType: string) => Promise<DiscussionAttachment>;
  remove: (attachmentId: string) => Promise<unknown>;
  /** Opens in a new tab (browser viewer). */
  open: (attachment: DiscussionAttachment) => Promise<void>;
  /** Saves under the original filename; the page stays where it is. */
  download: (attachment: DiscussionAttachment) => Promise<void>;
};

/** The URL carries `Content-Disposition: attachment`, so following it saves instead of navigating. */
function followDownloadUrl(url: string) {
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function useAttachmentApi(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
): AttachmentApi {
  return useMemo(
    () => ({
      upload: (file, contentType) =>
        uploadDiscussionFile(accessToken, orgId, projectId, discussionId, file, contentType),
      remove: (attachmentId) =>
        deleteAttachment(accessToken, orgId, projectId, discussionId, attachmentId),
      open: async (attachment) => {
        const data = await downloadAttachment(
          accessToken,
          orgId,
          projectId,
          discussionId,
          attachment.id,
        );
        window.open(data.downloadUrl, "_blank", "noopener,noreferrer");
      },
      download: async (attachment) => {
        const data = await downloadAttachment(
          accessToken,
          orgId,
          projectId,
          discussionId,
          attachment.id,
          "attachment",
        );
        followDownloadUrl(data.downloadUrl);
      },
    }),
    [accessToken, orgId, projectId, discussionId],
  );
}

export type DraftChip = {
  localId: string;
  file: File;
  previewUrl: string | null;
  attachment?: DiscussionAttachment;
  failed?: boolean;
};

export type DraftNotice = "type" | "size" | "limit" | null;

/**
 * Unsent uploads for one composer or edit form. Removing a chip (or discarding
 * the form) deletes the server-side draft; a successful send just forgets them.
 */
export function useDraftAttachments(api: AttachmentApi | undefined, existingCount = 0) {
  const [drafts, setDrafts] = useState<DraftChip[]>([]);
  const [notice, setNotice] = useState<DraftNotice>(null);
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const apiRef = useRef(api);
  apiRef.current = api;

  useEffect(
    () => () => {
      for (const chip of draftsRef.current) {
        if (chip.previewUrl) URL.revokeObjectURL(chip.previewUrl);
      }
    },
    [],
  );

  const add = useCallback(
    (files: File[]) => {
      const current = apiRef.current;
      if (!current || files.length === 0) return;
      let slots = remainingAttachmentSlots(existingCount, draftsRef.current.length);
      for (const file of files) {
        if (slots <= 0) {
          setNotice("limit");
          break;
        }
        const check = checkDiscussionFile(file);
        if (!check.ok) {
          setNotice(check.reason);
          continue;
        }
        slots -= 1;
        const localId = `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(16).slice(2)}`;
        const previewUrl = isImageAttachmentType(check.contentType) ? URL.createObjectURL(file) : null;
        const chip: DraftChip = { localId, file, previewUrl };
        draftsRef.current = [...draftsRef.current, chip];
        setDrafts(draftsRef.current);
        setNotice(null);
        current.upload(file, check.contentType).then(
          (attachment) => {
            if (!draftsRef.current.some((c) => c.localId === localId)) {
              void current.remove(attachment.id).catch(() => undefined);
              return;
            }
            setDrafts((list) => list.map((c) => (c.localId === localId ? { ...c, attachment } : c)));
          },
          () => {
            setDrafts((list) => list.map((c) => (c.localId === localId ? { ...c, failed: true } : c)));
          },
        );
      }
    },
    [existingCount],
  );

  const removeDraft = useCallback((localId: string) => {
    const chip = draftsRef.current.find((c) => c.localId === localId);
    if (!chip) return;
    if (chip.previewUrl) URL.revokeObjectURL(chip.previewUrl);
    if (chip.attachment) void apiRef.current?.remove(chip.attachment.id).catch(() => undefined);
    draftsRef.current = draftsRef.current.filter((c) => c.localId !== localId);
    setDrafts(draftsRef.current);
    setNotice(null);
  }, []);

  /** `discardUploads`: delete server drafts (cancel). Otherwise they were just linked (sent). */
  const reset = useCallback((discardUploads: boolean) => {
    for (const chip of draftsRef.current) {
      if (chip.previewUrl) URL.revokeObjectURL(chip.previewUrl);
      if (discardUploads && chip.attachment) {
        void apiRef.current?.remove(chip.attachment.id).catch(() => undefined);
      }
    }
    draftsRef.current = [];
    setDrafts([]);
    setNotice(null);
  }, []);

  const states: DraftState[] = drafts.map((c) => ({
    uploading: !c.attachment && !c.failed,
    failed: Boolean(c.failed),
    uploaded: Boolean(c.attachment),
  }));
  const uploadedIds = drafts.flatMap((c) => (c.attachment ? [c.attachment.id] : []));

  return { drafts, notice, add, removeDraft, reset, states, uploadedIds };
}

export function AttachButton({
  onFiles,
  disabled,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation("discussion");
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ALLOWED_ATTACHMENT_TYPES.join(",")}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          onFiles(files);
        }}
      />
      <button
        type="button"
        className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-caption font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 disabled:text-neutral-400"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <Paperclip className="h-4 w-4" aria-hidden />
        {t("attachments.attach")}
      </button>
    </>
  );
}

/**
 * Drag-and-drop target for OS files. Pass `undefined` to disable (the window
 * guard below then stops the browser from opening a dropped file).
 * Dropped files go through the same type/size/limit checks as Attach.
 */
export function useFileDropZone(onFiles: ((files: File[]) => void) | undefined) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const enabled = Boolean(onFiles);

  useEffect(() => {
    if (!enabled) {
      depth.current = 0;
      setDragging(false);
    }
  }, [enabled]);

  const bind = onFiles
    ? {
        onDragEnter: (event: DragEvent) => {
          if (!hasDraggedFiles(event.dataTransfer?.types)) return;
          event.preventDefault();
          depth.current += 1;
          setDragging(true);
        },
        onDragOver: (event: DragEvent) => {
          if (!hasDraggedFiles(event.dataTransfer?.types)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        },
        onDragLeave: (event: DragEvent) => {
          if (!hasDraggedFiles(event.dataTransfer?.types)) return;
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setDragging(false);
        },
        onDrop: (event: DragEvent) => {
          if (!hasDraggedFiles(event.dataTransfer?.types)) return;
          event.preventDefault();
          depth.current = 0;
          setDragging(false);
          onFiles(Array.from(event.dataTransfer.files));
        },
      }
    : {};
  return { dragging, bind };
}

/** Pointer-only hint; keyboard and screen-reader users attach with the Attach button. */
export function DropOverlay({ active }: { active: boolean }) {
  const { t } = useTranslation("discussion");
  if (!active) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-10 m-0 flex items-center justify-center border-2 border-dashed border-brand-500 bg-brand-50/90 text-label font-medium text-brand-700"
    >
      {t("attachments.dropHere")}
    </div>
  );
}

/**
 * A file dropped outside a drop zone would make the browser open it and leave
 * the page (losing drafts). Drop zones call preventDefault first, so they win.
 */
export function useWindowFileDropGuard() {
  useEffect(() => {
    const guard = (event: globalThis.DragEvent) => {
      if (event.defaultPrevented || !hasDraggedFiles(event.dataTransfer?.types)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);
}

export function DraftChips({
  drafts,
  notice,
  onRemove,
}: {
  drafts: DraftChip[];
  notice: DraftNotice;
  onRemove: (localId: string) => void;
}) {
  const { t } = useTranslation("discussion");
  if (drafts.length === 0 && !notice) return null;
  return (
    <div className="mt-2">
      {drafts.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label={t("attachments.draftsLabel")}>
          {drafts.map((chip) => {
            const Icon = attachmentTypeIcon(chip.file.type, chip.file.name);
            return (
              <li
                key={chip.localId}
                className={`flex max-w-56 items-center gap-2 border bg-white px-1.5 py-1 ${
                  chip.failed ? "border-danger" : "border-neutral-200"
                }`}
              >
                {chip.previewUrl ? (
                  <img src={chip.previewUrl} alt="" className="h-8 w-8 shrink-0 object-cover" />
                ) : (
                  <Icon className="h-5 w-5 shrink-0 text-neutral-500" aria-hidden />
                )}
                <span className="min-w-0 truncate text-caption text-neutral-700" title={chip.file.name}>
                  {chip.file.name}
                </span>
                {chip.failed ? (
                  <span className="shrink-0 text-caption text-danger">{t("attachments.failed")}</span>
                ) : !chip.attachment ? (
                  <span className="shrink-0 text-caption text-neutral-500">{t("attachments.uploading")}</span>
                ) : null}
                <button
                  type="button"
                  className="ml-auto shrink-0 rounded p-0.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"
                  aria-label={t("attachments.removeDraft", { name: chip.file.name })}
                  onClick={() => onRemove(chip.localId)}
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {notice ? (
        <p className="mt-1 text-caption text-danger" role="alert">
          {t(`attachments.notice.${notice}`)}
        </p>
      ) : null}
    </div>
  );
}

type UrlLookup = {
  urlFor: (id: string) => string | undefined;
  entryFor: (id: string) => UrlEntry | undefined;
  /** Resolves once the refetch settles, whether or not it succeeded. */
  refresh: () => Promise<void>;
};

const AttachmentUrlsContext = createContext<UrlLookup>({
  urlFor: () => undefined,
  entryFor: () => undefined,
  refresh: () => Promise.resolve(),
});

/** One batched URL request per 50 images on the rendered page (not one per thumbnail). */
export function AttachmentUrlsProvider({
  accessToken,
  orgId,
  projectId,
  discussionId,
  messages,
  children,
}: {
  accessToken: string;
  orgId: string;
  projectId: string;
  discussionId: string;
  messages: { attachments?: DiscussionAttachment[] }[];
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const batches = useMemo(() => imageIdBatches(messages), [messages]);
  const results = useQueries({
    queries: batches.map((ids) => ({
      queryKey: ["discussion-attachment-urls", orgId, projectId, discussionId, ids.join(",")],
      queryFn: () => getAttachmentUrls(accessToken, orgId, projectId, discussionId, ids),
      // Presigned GETs live 5 minutes; refetch a little before that.
      staleTime: 4 * 60_000,
      gcTime: 5 * 60_000,
    })),
  });
  const urls = new Map<string, UrlEntry>();
  for (const result of results) {
    for (const entry of result.data?.urls ?? []) urls.set(entry.id, entry);
  }
  const refresh = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: ["discussion-attachment-urls", orgId, projectId, discussionId],
      }),
    [queryClient, orgId, projectId, discussionId],
  );
  const value: UrlLookup = {
    urlFor: (id) => urls.get(id)?.url,
    entryFor: (id) => urls.get(id),
    refresh,
  };
  return <AttachmentUrlsContext.Provider value={value}>{children}</AttachmentUrlsContext.Provider>;
}

function Thumbnail({ attachment }: { attachment: DiscussionAttachment }) {
  const { urlFor, refresh } = useContext(AttachmentUrlsContext);
  const [retried, setRetried] = useState(false);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const url = urlFor(attachment.id);
  if (url && brokenUrl === url) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-neutral-50 text-neutral-400">
        <ImageOff className="h-6 w-6" aria-hidden />
      </div>
    );
  }
  if (!url) {
    return <div className="h-full w-full animate-pulse bg-neutral-100" aria-hidden />;
  }
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      className="h-full w-full object-cover"
      onLoad={() => setRetried(false)}
      onError={() => {
        if (retried) {
          setBrokenUrl(url);
          return;
        }
        setRetried(true);
        void refresh();
      }}
    />
  );
}

/**
 * Posted files on a message. Images show as thumbnails that open a lightbox for
 * this message's images; PDFs show as cards that open in a new tab and have
 * their own Download button. Every URL is a fresh short-lived presigned GET.
 */
function approvalBadgeKey(status: DiscussionAttachment["approvalStatus"]): string | null {
  if (status === "approved") return "attachments.approvalApproved";
  if (status === "rejected") return "attachments.approvalRejected";
  if (status === "pending") return "attachments.approvalPending";
  return null;
}

export function MessageAttachments({
  attachments,
  api,
  canDelete,
  onDelete,
  removedIds,
  onToggleRemove,
  projectId,
  discussionId,
}: {
  attachments: DiscussionAttachment[];
  api?: AttachmentApi;
  canDelete?: boolean;
  onDelete?: (attachment: DiscussionAttachment) => void;
  /** Edit mode: files marked for removal on save. */
  removedIds?: Set<string>;
  onToggleRemove?: (attachment: DiscussionAttachment) => void;
  projectId?: string;
  discussionId?: string;
}) {
  const { t, i18n } = useTranslation("discussion");
  const { entryFor, refresh } = useContext(AttachmentUrlsContext);
  const images = useMemo(
    () => attachments.filter((a) => isImageAttachmentType(a.contentType)),
    [attachments],
  );
  const [viewing, setViewing] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const thumbRefs = useRef(new Map<string, HTMLButtonElement>());
  const viewIndex = viewing === null || images.length === 0 ? null : Math.min(viewing, images.length - 1);

  const closeViewer = useCallback(() => {
    const last = viewIndex === null ? undefined : images[viewIndex];
    // Focus before unmounting the dialog: rAF never fires in a background tab.
    if (last) thumbRefs.current.get(last.id)?.focus();
    setViewing(null);
  }, [images, viewIndex]);

  const runAction = (action: Promise<void> | undefined, failedKey: string) => {
    setActionError(null);
    void action?.catch((error: unknown) => setActionError(attachmentErrorKey(error) ?? failedKey));
  };

  if (attachments.length === 0) return null;
  return (
    <>
    <ul className="mt-2 flex flex-wrap gap-2" aria-label={t("attachments.listLabel")}>
      {attachments.map((attachment) => {
        const image = isImageAttachmentType(attachment.contentType);
        const Icon = attachmentTypeIcon(attachment.contentType, attachment.originalFilename);
        const marked = removedIds?.has(attachment.id) ?? false;
        const proofable =
          attachment.messageId !== null && isTaskFileProofable(attachment.contentType);
        const proofTo =
          proofable && projectId && discussionId
            ? `/projects/${projectId}/discussion/${discussionId}/proof/${attachment.id}`
            : null;
        const badgeKey = approvalBadgeKey(attachment.approvalStatus);
        return (
          <li
            key={attachment.id}
            className={`group/att relative border border-neutral-200 bg-white ${marked ? "opacity-40" : ""}`}
          >
            {badgeKey ? (
              <span className="absolute left-1 top-1 z-[1] rounded bg-white/90 px-1 py-0.5 text-[10px] font-medium uppercase tracking-wide text-neutral-600 shadow-sm">
                {t(badgeKey)}
              </span>
            ) : null}
            {image ? (
              <button
                ref={(node) => {
                  if (node) thumbRefs.current.set(attachment.id, node);
                  else thumbRefs.current.delete(attachment.id);
                }}
                type="button"
                className="block h-24 w-24 overflow-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
                title={attachment.originalFilename}
                aria-label={t("attachments.view", { name: attachment.originalFilename })}
                aria-haspopup="dialog"
                onClick={() => {
                  setActionError(null);
                  setViewing(images.findIndex((a) => a.id === attachment.id));
                }}
              >
                <Thumbnail attachment={attachment} />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="flex h-24 w-44 flex-col justify-between p-2 pr-8 text-left hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
                  title={attachment.originalFilename}
                  aria-label={t("attachments.open", { name: attachment.originalFilename })}
                  onClick={() => runAction(api?.open(attachment), "attachments.openFailed")}
                >
                  <Icon className="h-6 w-6 text-neutral-500" aria-hidden />
                  <span className="line-clamp-2 break-all text-caption text-neutral-800">
                    {attachment.originalFilename}
                  </span>
                  <span className="text-caption text-neutral-500">
                    {formatBytes(attachment.byteSize, i18n.language)}
                  </span>
                </button>
                <div className="absolute bottom-1 right-1 flex gap-0.5">
                  {proofTo ? (
                    <Link
                      to={proofTo}
                      state={{ from: window.location.pathname + window.location.search }}
                      className="rounded p-1 text-brand-600 hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-brand-500"
                      aria-label={t("attachments.openProof", { name: attachment.originalFilename })}
                      title={t("attachments.openProofShort")}
                    >
                      <MapPin className="h-4 w-4" aria-hidden />
                    </Link>
                  ) : null}
                  {api ? (
                    <button
                      type="button"
                      className="rounded p-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-brand-500"
                      aria-label={t("attachments.download", { name: attachment.originalFilename })}
                      title={t("attachments.downloadShort")}
                      onClick={() => runAction(api.download(attachment), "attachments.downloadFailed")}
                    >
                      <Download className="h-4 w-4" aria-hidden />
                    </button>
                  ) : null}
                </div>
              </>
            )}
            {image && proofTo ? (
              <Link
                to={proofTo}
                state={{ from: window.location.pathname + window.location.search }}
                className="absolute bottom-1 right-1 rounded bg-white/90 p-0.5 text-brand-600 shadow-sm hover:bg-brand-50"
                aria-label={t("attachments.openProof", { name: attachment.originalFilename })}
                title={t("attachments.openProofShort")}
              >
                <MapPin className="h-3.5 w-3.5" aria-hidden />
              </Link>
            ) : null}
            {onToggleRemove ? (
              <button
                type="button"
                className="absolute right-1 top-1 rounded bg-white/90 p-0.5 text-neutral-600 shadow-sm hover:text-neutral-900"
                aria-label={
                  marked
                    ? t("attachments.keep", { name: attachment.originalFilename })
                    : t("attachments.remove", { name: attachment.originalFilename })
                }
                aria-pressed={marked}
                onClick={() => onToggleRemove(attachment)}
              >
                {marked ? <Undo2 className="h-3.5 w-3.5" aria-hidden /> : <X className="h-3.5 w-3.5" aria-hidden />}
              </button>
            ) : canDelete && onDelete ? (
              <button
                type="button"
                className="absolute right-1 top-1 rounded bg-white/90 p-0.5 text-neutral-600 opacity-0 shadow-sm hover:text-danger focus:opacity-100 group-hover/att:opacity-100"
                aria-label={t("attachments.delete", { name: attachment.originalFilename })}
                onClick={() => {
                  if (window.confirm(t("attachments.deleteConfirm", { name: attachment.originalFilename }))) {
                    onDelete(attachment);
                  }
                }}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
    {actionError ? (
      <p role="alert" className="mt-1 text-caption text-danger">
        {t(actionError)}
      </p>
    ) : null}
    {viewIndex !== null ? (
      <AttachmentLightbox
        images={images}
        index={viewIndex}
        onIndexChange={setViewing}
        onClose={closeViewer}
        entryFor={entryFor}
        refresh={refresh}
        onDownload={api ? (attachment) => api.download(attachment) : undefined}
      />
    ) : null}
    </>
  );
}
