import { useEffect, useRef, useState } from "react";
import { Paperclip, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { OrgMember } from "../board/api";
import { UserAvatar } from "../board/UserAvatar";
import type { TaskAttachment, TaskComment } from "./api";
import { CommentActionsMenu } from "./CommentActionsMenu";
import {
  ALLOWED_ATTACHMENT_TYPES,
  clipboardImageFiles,
  declaredContentType,
  formatInstant,
  isImageAttachmentType,
  MAX_ATTACHMENT_BYTES,
} from "./files";
import { canMutateComment } from "./permissions";
import { draftUploadsToDeleteOnEditEnd } from "./commentEdit";

type DraftChip = {
  localId: string;
  file: File;
  previewUrl: string;
  attachment?: TaskAttachment;
  error?: string;
};

function CommentFileChip({
  name,
  contentType,
  previewUrl,
  pending,
  removeLabel,
  onRemove,
  onOpen,
}: {
  name: string;
  contentType: string;
  previewUrl?: string | null;
  pending?: boolean;
  removeLabel?: string;
  onRemove?: () => void;
  onOpen?: () => void;
}) {
  const image = isImageAttachmentType(contentType);
  return (
    <li className="flex items-center gap-2 border border-neutral-200 bg-white px-1.5 py-1">
      {image && previewUrl ? (
        <button type="button" className="shrink-0" onClick={onOpen} disabled={!onOpen}>
          <img src={previewUrl} alt="" className="h-10 w-10 object-cover" />
        </button>
      ) : null}
      {onOpen ? (
        <button
          type="button"
          className="min-w-0 truncate text-left text-caption font-medium text-brand-500 hover:text-brand-600"
          onClick={onOpen}
          title={name}
        >
          {name}
        </button>
      ) : (
        <span className="min-w-0 truncate text-caption text-neutral-700">{name}</span>
      )}
      {pending ? <span className="text-caption text-neutral-500">…</span> : null}
      {onRemove ? (
        <button
          type="button"
          className="ml-auto shrink-0 text-neutral-500 hover:text-neutral-900"
          aria-label={removeLabel ?? name}
          onClick={onRemove}
        >
          <X size={14} strokeWidth={2} />
        </button>
      ) : null}
    </li>
  );
}

function PostedAttachmentChip({
  attachment,
  canRemove,
  pending,
  getPreviewUrl,
  onOpen,
  onRemove,
}: {
  attachment: TaskAttachment;
  canRemove: boolean;
  pending?: boolean;
  getPreviewUrl: (attachment: TaskAttachment) => Promise<string>;
  onOpen: (attachment: TaskAttachment) => void;
  onRemove?: (attachment: TaskAttachment) => void;
}) {
  const { t } = useTranslation("task");
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!isImageAttachmentType(attachment.contentType)) {
      return;
    }
    let cancelled = false;
    void getPreviewUrl(attachment).then((next) => {
      if (!cancelled) {
        setUrl(next);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [attachment, getPreviewUrl]);

  return (
    <CommentFileChip
      name={attachment.originalFilename}
      contentType={attachment.contentType}
      previewUrl={url}
      removeLabel={t("attachmentRemove")}
      onOpen={() => onOpen(attachment)}
      onRemove={
        canRemove && onRemove
          ? () => {
              if (pending) {
                return;
              }
              onRemove(attachment);
            }
          : undefined
      }
    />
  );
}

export function CommentsSection({
  comments,
  members,
  userId,
  role,
  timeZone,
  canWrite,
  pending,
  error,
  onCreate,
  onPatch,
  onDelete,
  onRemoveAttachment,
  onUploadFile,
  onPreviewUrl,
  onOpenAttachment,
  hideChrome = false,
  layout = "stack",
}: {
  comments: TaskComment[];
  members: OrgMember[];
  userId: string;
  role: string | undefined;
  timeZone: string;
  canWrite: boolean;
  pending: boolean;
  error?: string;
  onCreate: (body: string, attachmentIds: string[]) => Promise<void>;
  onPatch: (commentId: string, body: string, attachmentIds: string[]) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  onRemoveAttachment?: (attachment: TaskAttachment) => Promise<void>;
  onUploadFile: (file: File) => Promise<TaskAttachment>;
  onPreviewUrl: (attachment: TaskAttachment) => Promise<string>;
  onOpenAttachment: (attachment: TaskAttachment) => Promise<void>;
  hideChrome?: boolean;
  layout?: "stack" | "pane";
}) {
  const { t } = useTranslation("task");
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [chips, setChips] = useState<DraftChip[]>([]);
  const [editChips, setEditChips] = useState<DraftChip[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const editFileRef = useRef<HTMLInputElement>(null);
  const nameById = new Map(members.map((member) => [member.userId, member.name]));
  const uploading = chips.some((chip) => !chip.attachment && !chip.error);
  const editUploading = editChips.some((chip) => !chip.attachment && !chip.error);
  const readyIds = chips.flatMap((chip) => (chip.attachment ? [chip.attachment.id] : []));
  const editReadyIds = editChips.flatMap((chip) => (chip.attachment ? [chip.attachment.id] : []));
  const canPost = draft.trim().length > 0 || readyIds.length > 0;
  const pane = layout === "pane";

  const clearChips = (setter: typeof setChips) => {
    setter((current) => {
      for (const chip of current) {
        URL.revokeObjectURL(chip.previewUrl);
      }
      return [];
    });
  };

  const removeChip = (localId: string, setter: typeof setChips) => {
    setter((current) => {
      const row = current.find((chip) => chip.localId === localId);
      if (row) {
        URL.revokeObjectURL(row.previewUrl);
      }
      return current.filter((chip) => chip.localId !== localId);
    });
  };

  const queueFiles = (files: File[], setter: typeof setChips) => {
    if (!canWrite || files.length === 0) {
      return;
    }
    for (const file of files) {
      const contentType = declaredContentType(file);
      if (!contentType) {
        setAttachError(t("errors.fileType"));
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setAttachError(t("errors.fileTooLarge"));
        continue;
      }
      const localId = `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(16).slice(2)}`;
      const previewUrl = URL.createObjectURL(file);
      setAttachError(null);
      setter((current) => [...current, { localId, file, previewUrl }]);
      void onUploadFile(file)
        .then((attachment) => {
          setter((current) =>
            current.map((chip) => (chip.localId === localId ? { ...chip, attachment } : chip)),
          );
        })
        .catch(() => {
          setter((current) =>
            current.map((chip) =>
              chip.localId === localId ? { ...chip, error: t("errors.uploadFailed") } : chip,
            ),
          );
        });
    }
  };

  const startEdit = (comment: TaskComment) => {
    clearChips(setEditChips);
    setEditingId(comment.id);
    setEditBody(comment.body);
    setAttachError(null);
  };

  /** Leave edit mode without deleting draft uploads (they are already linked on save). */
  const finishEdit = () => {
    clearChips(setEditChips);
    setEditingId(null);
    setEditBody("");
  };

  /** Discard edit: delete unlinked draft uploads so they do not linger as Files orphans. */
  const cancelEdit = () => {
    const orphanIds = editChips.flatMap((chip) => (chip.attachment ? [chip.attachment.id] : []));
    const toDelete = draftUploadsToDeleteOnEditEnd("cancel", orphanIds);
    const orphans = editChips.flatMap((chip) =>
      chip.attachment && toDelete.includes(chip.attachment.id) ? [chip.attachment] : [],
    );
    finishEdit();
    if (onRemoveAttachment) {
      for (const attachment of orphans) {
        void onRemoveAttachment(attachment);
      }
    }
  };

  const feed = (
    <>
      {hideChrome || pane ? null : <h3 className="text-subtitle font-semibold text-neutral-900">{t("commentsTitle")}</h3>}
      {comments.length === 0 ? (
        <p className={pane ? "text-caption text-neutral-500" : "mt-2 text-caption text-neutral-500"}>
          {t("commentsEmpty")}
        </p>
      ) : (
        <ul className={pane ? "space-y-3 bg-neutral-50 px-2 py-2" : "mt-2 space-y-3 bg-neutral-50 px-2 py-2"}>
          {comments.map((comment) => {
            const canMutate = canMutateComment(role, userId, comment.authorId);
            const editing = editingId === comment.id;
            const attachments = comment.attachments ?? [];
            return (
              <li
                key={comment.id}
                data-focus-id={comment.id}
                className="border border-neutral-200 bg-white px-2 py-2"
              >
                <div className="flex items-start gap-2">
                  <UserAvatar
                    person={{
                      userId: comment.authorId,
                      name: nameById.get(comment.authorId) ?? "",
                    }}
                  />
                  <p className="min-w-0 flex-1 text-caption text-neutral-500">
                    {nameById.get(comment.authorId) ?? t("byUser", { name: comment.authorId.slice(0, 8) })}
                    {" · "}
                    {formatInstant(comment.createdAt, timeZone)}
                  </p>
                  {canMutate && !editing ? (
                    <CommentActionsMenu
                      disabled={pending}
                      onEdit={() => {
                        startEdit(comment);
                      }}
                      onDelete={() => {
                        void onDelete(comment.id);
                      }}
                    />
                  ) : null}
                </div>
                {editing ? (
                  <form
                    className="mt-2 space-y-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const next = editBody.trim();
                      if (!next || pending || editUploading) {
                        return;
                      }
                      void onPatch(comment.id, next, editReadyIds).then(() => {
                        finishEdit();
                      });
                    }}
                  >
                    <textarea
                      value={editBody}
                      onChange={(event) => setEditBody(event.target.value)}
                      onPaste={(event) => {
                        const files = clipboardImageFiles(event.clipboardData);
                        if (files.length === 0) {
                          return;
                        }
                        event.preventDefault();
                        queueFiles(files, setEditChips);
                      }}
                      rows={3}
                      className="field w-full"
                    />
                    {attachments.length > 0 || editChips.length > 0 ? (
                      <ul className="space-y-1">
                        {attachments.map((attachment) => (
                          <PostedAttachmentChip
                            key={attachment.id}
                            attachment={attachment}
                            canRemove={canMutate}
                            pending={pending}
                            getPreviewUrl={onPreviewUrl}
                            onOpen={(row) => {
                              void onOpenAttachment(row);
                            }}
                            onRemove={
                              onRemoveAttachment
                                ? (row) => {
                                    void onRemoveAttachment(row);
                                  }
                                : undefined
                            }
                          />
                        ))}
                        {editChips.map((chip) => (
                          <CommentFileChip
                            key={chip.localId}
                            name={chip.file.name}
                            contentType={declaredContentType(chip.file) ?? chip.file.type}
                            previewUrl={chip.previewUrl}
                            pending={!chip.attachment && !chip.error}
                            onRemove={() => removeChip(chip.localId, setEditChips)}
                          />
                        ))}
                      </ul>
                    ) : null}
                    {editChips.some((chip) => chip.error) ? (
                      <p className="text-caption text-danger" role="alert">
                        {editChips.find((chip) => chip.error)?.error}
                      </p>
                    ) : null}
                    <div className="flex items-center gap-2">
                      <input
                        ref={editFileRef}
                        type="file"
                        accept={ALLOWED_ATTACHMENT_TYPES.join(",")}
                        className="sr-only"
                        onChange={(event) => {
                          const files = Array.from(event.target.files ?? []);
                          event.target.value = "";
                          queueFiles(files, setEditChips);
                        }}
                      />
                      <button
                        type="button"
                        className="inline-flex h-8 w-8 items-center justify-center text-neutral-700 hover:text-brand-500"
                        aria-label={t("commentAttach")}
                        title={t("commentAttach")}
                        disabled={pending}
                        onClick={() => editFileRef.current?.click()}
                      >
                        <Paperclip size={16} strokeWidth={2} />
                      </button>
                      <button
                        type="submit"
                        disabled={pending || editUploading || !editBody.trim()}
                        className="btn-primary px-2.5 py-1 text-caption"
                      >
                        {t("commentSave")}
                      </button>
                      <button
                        type="button"
                        className="btn-quiet px-2.5 py-1 text-caption"
                        onClick={() => cancelEdit()}
                      >
                        {t("commentCancel")}
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {comment.body.trim() ? (
                      <p className="mt-1 whitespace-pre-wrap text-body text-neutral-900">{comment.body}</p>
                    ) : null}
                    {attachments.length > 0 ? (
                      <ul className="mt-2 space-y-1">
                        {attachments.map((attachment) => (
                          <PostedAttachmentChip
                            key={attachment.id}
                            attachment={attachment}
                            canRemove={canMutate}
                            pending={pending}
                            getPreviewUrl={onPreviewUrl}
                            onOpen={(row) => {
                              void onOpenAttachment(row);
                            }}
                            onRemove={
                              onRemoveAttachment
                                ? (row) => {
                                    void onRemoveAttachment(row);
                                  }
                                : undefined
                            }
                          />
                        ))}
                      </ul>
                    ) : null}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );

  const composer = canWrite ? (
    <form
      className={pane ? "space-y-2 bg-white p-3" : "mt-3 space-y-2 border border-neutral-200 bg-white p-2"}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canPost || pending || uploading) {
          return;
        }
        void onCreate(draft.trim(), readyIds).then(() => {
          setDraft("");
          clearChips(setChips);
        });
      }}
    >
      <textarea
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onPaste={(event) => {
          const files = clipboardImageFiles(event.clipboardData);
          if (files.length === 0) {
            return;
          }
          event.preventDefault();
          queueFiles(files, setChips);
        }}
        rows={3}
        placeholder={t("commentPlaceholder")}
        className="field w-full"
      />
      {chips.length > 0 ? (
        <ul className="space-y-1">
          {chips.map((chip) => (
            <CommentFileChip
              key={chip.localId}
              name={chip.file.name}
              contentType={declaredContentType(chip.file) ?? chip.file.type}
              previewUrl={chip.previewUrl}
              pending={!chip.attachment && !chip.error}
              onRemove={() => removeChip(chip.localId, setChips)}
            />
          ))}
        </ul>
      ) : null}
      {chips.some((chip) => chip.error) ? (
        <p className="text-caption text-danger" role="alert">
          {chips.find((chip) => chip.error)?.error}
        </p>
      ) : null}
      {attachError || error ? (
        <p className="text-caption text-danger" role="alert">
          {attachError ?? error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept={ALLOWED_ATTACHMENT_TYPES.join(",")}
          className="sr-only"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            queueFiles(files, setChips);
          }}
        />
        <button
          type="button"
          className="inline-flex h-8 w-8 items-center justify-center text-neutral-700 hover:text-brand-500"
          aria-label={t("commentAttach")}
          title={t("commentAttach")}
          disabled={pending}
          onClick={() => fileRef.current?.click()}
        >
          <Paperclip size={16} strokeWidth={2} />
        </button>
        <button
          type="submit"
          disabled={pending || uploading || !canPost}
          className="btn-primary px-2.5 py-1 text-caption"
        >
          {t("commentPost")}
        </button>
      </div>
    </form>
  ) : null;

  if (pane) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{feed}</div>
        {composer ? <div className="shrink-0 border-t border-neutral-200">{composer}</div> : null}
      </div>
    );
  }

  return (
    <section className={hideChrome ? undefined : "-mx-4 border-t-2 border-brand-500 bg-white px-4 py-4"}>
      {feed}
      {composer}
    </section>
  );
}
