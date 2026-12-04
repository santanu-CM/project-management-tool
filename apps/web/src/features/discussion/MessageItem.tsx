import { useCallback, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MoreHorizontal } from "lucide-react";
import { useDismiss } from "../shell/useDismiss";
import { clipboardImageFiles } from "../task-detail/files";
import type { DiscussionAttachment, DiscussionMessage } from "./api";
import { canSendWithDrafts } from "./attachmentHelpers";
import {
  AttachButton,
  attachmentErrorKey,
  DraftChips,
  DropOverlay,
  MessageAttachments,
  useDraftAttachments,
  useFileDropZone,
  type AttachmentApi,
} from "./MessageAttachments";

export function formatWhen(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
}

export type MessageSave = {
  body: string;
  attachmentIds?: string[];
  removeAttachmentIds?: string[];
};

type MessageItemProps = {
  message: DiscussionMessage;
  timeZone: string;
  canMutate: boolean;
  /** Resolves on success (edit form closes); rejects to keep editing. */
  onSave: (input: MessageSave) => Promise<unknown>;
  onDelete: () => void;
  onReply?: () => void;
  /** Rendered directly under the body. */
  reactions?: ReactNode;
  /** Rendered under the body (thread for top-level messages). */
  children?: ReactNode;
  attachmentApi?: AttachmentApi;
  /** Author on a writable topic: may add/remove files while editing. */
  canEditAttachments?: boolean;
  /** Author/moderator/client-author on a writable topic: may delete posted files. */
  canDeleteAttachments?: boolean;
  onDeleteAttachment?: (attachment: DiscussionAttachment) => Promise<unknown>;
  projectId?: string;
  discussionId?: string;
};

export function MessageItem({
  message,
  timeZone,
  canMutate,
  onSave,
  onDelete,
  onReply,
  reactions,
  children,
  attachmentApi,
  canEditAttachments = false,
  canDeleteAttachments = false,
  onDeleteAttachment,
  projectId,
  discussionId,
}: MessageItemProps) {
  const { t } = useTranslation("discussion");
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  useDismiss(menuOpen, closeMenu, menuRef);
  const attachments = message.attachments ?? [];

  return (
    <li className="group relative">
      <div className="flex items-baseline justify-between gap-3">
        <div className="text-label font-medium text-neutral-900">
          {message.author.name}
          <span className="ml-2 text-caption font-normal text-neutral-500">
            {formatWhen(message.createdAt, timeZone)}
          </span>
        </div>
        {canMutate ? (
          <div ref={menuRef} className="relative">
            <button
              type="button"
              className="rounded p-1 text-neutral-500 opacity-0 hover:bg-neutral-100 group-hover:opacity-100 focus:opacity-100"
              aria-label={t("messageActions")}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {menuOpen ? (
              <div className="absolute right-0 z-10 mt-1 w-28 rounded border border-neutral-200 bg-white py-1 shadow-sm">
                <button
                  type="button"
                  className="block w-full px-3 py-1.5 text-left text-caption hover:bg-neutral-50"
                  onClick={() => {
                    setEditing(true);
                    setMenuOpen(false);
                  }}
                >
                  {t("edit")}
                </button>
                <button
                  type="button"
                  className="block w-full px-3 py-1.5 text-left text-caption text-danger-600 hover:bg-neutral-50"
                  onClick={() => {
                    setMenuOpen(false);
                    onDelete();
                  }}
                >
                  {t("delete")}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {editing ? (
        <MessageEditForm
          message={message}
          attachmentApi={canEditAttachments ? attachmentApi : undefined}
          viewApi={attachmentApi}
          projectId={projectId}
          discussionId={discussionId}
          onSave={onSave}
          onDone={() => setEditing(false)}
        />
      ) : (
        <>
          {message.body ? (
            <p className="mt-1 whitespace-pre-wrap text-body text-neutral-800">{message.body}</p>
          ) : null}
          <MessageAttachments
            attachments={attachments}
            api={attachmentApi}
            projectId={projectId}
            discussionId={discussionId}
            canDelete={canDeleteAttachments}
            onDelete={(attachment) => {
              setAttachmentError(null);
              onDeleteAttachment?.(attachment).catch((error: unknown) => {
                setAttachmentError(attachmentErrorKey(error) ?? "errors.attachmentDeleteFailed");
              });
            }}
          />
          {attachmentError ? (
            <p role="alert" className="mt-1 text-caption text-danger">
              {t(attachmentError)}
            </p>
          ) : null}
        </>
      )}
      {reactions}
      {onReply ? (
        <button
          type="button"
          className="mt-1 text-caption font-medium text-neutral-500 hover:text-brand-600"
          onClick={onReply}
        >
          {t("reply")}
        </button>
      ) : null}
      {children}
    </li>
  );
}

function MessageEditForm({
  message,
  attachmentApi,
  viewApi,
  projectId,
  discussionId,
  onSave,
  onDone,
}: {
  message: DiscussionMessage;
  /** Set only when the editor may change files (author). */
  attachmentApi?: AttachmentApi;
  viewApi?: AttachmentApi;
  projectId?: string;
  discussionId?: string;
  onSave: (input: MessageSave) => Promise<unknown>;
  onDone: () => void;
}) {
  const { t } = useTranslation("discussion");
  const existing = message.attachments ?? [];
  const [editBody, setEditBody] = useState(message.body);
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const kept = existing.length - removed.size;
  const files = useDraftAttachments(attachmentApi, kept);
  const drop = useFileDropZone(attachmentApi && !saving ? files.add : undefined);
  const canSave = canSendWithDrafts(editBody, files.states, kept) && !saving;

  const cancel = () => {
    files.reset(true);
    onDone();
  };

  return (
    <form
      className="relative mt-2 space-y-2"
      {...drop.bind}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave) return;
        const input: MessageSave = { body: editBody.trim() };
        if (attachmentApi) {
          if (files.uploadedIds.length > 0) input.attachmentIds = files.uploadedIds;
          if (removed.size > 0) input.removeAttachmentIds = [...removed];
        }
        setSaving(true);
        setErrorKey(null);
        onSave(input).then(
          () => {
            files.reset(false);
            onDone();
          },
          (error: unknown) => {
            setSaving(false);
            setErrorKey(attachmentErrorKey(error) ?? "errors.saveFailed");
          },
        );
      }}
    >
      <DropOverlay active={drop.dragging} />
      <textarea
        className="input min-h-20 w-full"
        value={editBody}
        onChange={(event) => setEditBody(event.target.value)}
        onPaste={(event) => {
          if (!attachmentApi) return;
          const images = clipboardImageFiles(event.clipboardData);
          if (images.length === 0) return;
          event.preventDefault();
          files.add(images);
        }}
        maxLength={10_000}
      />
      <MessageAttachments
        attachments={existing}
        api={viewApi}
        projectId={projectId}
        discussionId={discussionId}
        removedIds={removed}
        onToggleRemove={
          attachmentApi
            ? (attachment) =>
                setRemoved((current) => {
                  const next = new Set(current);
                  if (next.has(attachment.id)) next.delete(attachment.id);
                  else next.add(attachment.id);
                  return next;
                })
            : undefined
        }
      />
      {attachmentApi ? (
        <DraftChips drafts={files.drafts} notice={files.notice} onRemove={files.removeDraft} />
      ) : null}
      {errorKey ? (
        <p role="alert" className="text-caption text-danger">
          {t(errorKey)}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <button type="submit" className="btn-primary px-2.5 py-1 text-caption" disabled={!canSave}>
          {t("save")}
        </button>
        <button type="button" className="btn-secondary px-2.5 py-1 text-caption" onClick={cancel}>
          {t("cancel")}
        </button>
        {attachmentApi ? <AttachButton onFiles={files.add} disabled={saving} /> : null}
      </div>
    </form>
  );
}
