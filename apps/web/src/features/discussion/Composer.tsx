import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../lib/api";
import { useDismiss } from "../shell/useDismiss";
import {
  activeMentionQuery,
  filterMentionCandidates,
  mentionIdsStillInBody,
  upsertMentionPick,
  type MentionCandidate,
  type MentionPick,
} from "./mentionHelpers";
import { clipboardImageFiles } from "../task-detail/files";
import { canSendWithDrafts } from "./attachmentHelpers";
import {
  AttachButton,
  attachmentErrorKey,
  DraftChips,
  DropOverlay,
  useDraftAttachments,
  useFileDropZone,
  type AttachmentApi,
} from "./MessageAttachments";

export type ComposerSubmit = { body: string; mentionUserIds: string[]; attachmentIds: string[] };

type ComposerProps = {
  /** Already narrowed by topic visibility (participants for private topics). */
  mentionMembers: MentionCandidate[];
  selfUserId: string | null;
  placeholder: string;
  submitLabel: string;
  failedLabel: string;
  isPending: boolean;
  error: unknown;
  /** Resolves on success (draft clears); rejects to keep the draft. */
  onSubmit: (input: ComposerSubmit) => Promise<unknown>;
  className?: string;
  textareaClassName?: string;
  /** Changing this value focuses the textarea. */
  focusToken?: number;
  /** Omit to hide file attaching. */
  attachmentApi?: AttachmentApi;
};

export function Composer({
  mentionMembers,
  selfUserId,
  placeholder,
  submitLabel,
  failedLabel,
  isPending,
  error,
  onSubmit,
  className = "relative",
  textareaClassName = "input min-h-20 w-full",
  focusToken,
  attachmentApi,
}: ComposerProps) {
  const { t } = useTranslation("discussion");
  const [draft, setDraft] = useState("");
  const files = useDraftAttachments(attachmentApi);
  const drop = useFileDropZone(attachmentApi && !isPending ? files.add : undefined);
  const canSend = canSendWithDrafts(draft, files.states) && !isPending;
  const errorKey = attachmentErrorKey(error);
  const [mentionPicks, setMentionPicks] = useState<MentionPick[]>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState("");
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionStart, setMentionStart] = useState(0);
  const draftRef = useRef<HTMLTextAreaElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const closeMention = useCallback(() => setMentionOpen(false), []);
  useDismiss(mentionOpen, closeMention, formRef);

  useEffect(() => {
    if (focusToken) draftRef.current?.focus();
  }, [focusToken]);

  const mentionCandidates = useMemo(
    () =>
      filterMentionCandidates(mentionMembers, {
        selfUserId,
        query: mentionQuery,
        limit: 8,
      }),
    [mentionMembers, mentionQuery, selfUserId],
  );

  const applyMention = (member: MentionCandidate) => {
    const el = draftRef.current;
    const cursor = el?.selectionStart ?? draft.length;
    const active = activeMentionQuery(draft, cursor);
    const start = active?.start ?? mentionStart;
    const before = draft.slice(0, start);
    const after = draft.slice(cursor);
    const insertion = `@${member.name} `;
    const next = `${before}${insertion}${after}`;
    setDraft(next);
    setMentionPicks((prev) =>
      upsertMentionPick(prev, { userId: member.userId, name: member.name }),
    );
    setMentionOpen(false);
    setMentionQuery("");
    requestAnimationFrame(() => {
      const pos = before.length + insertion.length;
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };

  const onDraftChange = (value: string, cursor: number) => {
    setDraft(value);
    const active = activeMentionQuery(value, cursor);
    if (!active) {
      setMentionOpen(false);
      return;
    }
    setMentionOpen(true);
    setMentionQuery(active.query);
    setMentionStart(active.start);
    setMentionIndex(0);
  };

  return (
    <form
      ref={formRef}
      className={className}
      {...drop.bind}
      onSubmit={(event) => {
        event.preventDefault();
        const body = draft.trim();
        if (!canSend) return;
        onSubmit({
          body,
          mentionUserIds: mentionIdsStillInBody(body, mentionPicks),
          attachmentIds: files.uploadedIds,
        }).then(
          () => {
            setDraft("");
            setMentionPicks([]);
            setMentionOpen(false);
            files.reset(false);
          },
          () => undefined,
        );
      }}
    >
      <DropOverlay active={drop.dragging} />
      {mentionOpen ? (
        <div
          className="absolute bottom-full left-4 right-4 z-20 mb-1 max-h-48 max-w-72 overflow-auto border border-neutral-200 bg-white shadow-sm"
          role="listbox"
          aria-label={t("mentionHint")}
        >
          {mentionCandidates.length === 0 ? (
            <p className="px-3 py-2 text-caption text-neutral-500">{t("mentionEmpty")}</p>
          ) : (
            mentionCandidates.map((member, index) => (
              <button
                key={member.userId}
                type="button"
                role="option"
                aria-selected={index === mentionIndex}
                className={`flex w-full flex-col px-3 py-2 text-left hover:bg-neutral-50 ${
                  index === mentionIndex ? "bg-brand-50" : ""
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applyMention(member);
                }}
              >
                <span className="text-body text-neutral-900">{member.name}</span>
                <span className="text-caption text-neutral-500">{member.email}</span>
              </button>
            ))
          )}
        </div>
      ) : null}
      <textarea
        ref={draftRef}
        className={textareaClassName}
        value={draft}
        onChange={(event) => onDraftChange(event.target.value, event.target.selectionStart ?? 0)}
        onKeyDown={(event) => {
          if (!mentionOpen || mentionCandidates.length === 0) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setMentionIndex((i) => (i + 1) % mentionCandidates.length);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            applyMention(mentionCandidates[mentionIndex]!);
          } else if (event.key === "Escape") {
            event.preventDefault();
            setMentionOpen(false);
          }
        }}
        onPaste={(event) => {
          if (!attachmentApi) return;
          const images = clipboardImageFiles(event.clipboardData);
          if (images.length === 0) return;
          event.preventDefault();
          files.add(images);
        }}
        placeholder={placeholder}
        maxLength={10_000}
      />
      {attachmentApi ? (
        <DraftChips drafts={files.drafts} notice={files.notice} onRemove={files.removeDraft} />
      ) : null}
      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {attachmentApi ? <AttachButton onFiles={files.add} disabled={isPending} /> : null}
          {error ? (
            <p className="text-caption text-danger-600">
              {error instanceof ApiError && error.code === "DISCUSSION_MENTION_INVALID"
                ? t("errors.mentionInvalid")
                : errorKey
                  ? t(errorKey)
                  : failedLabel}
            </p>
          ) : null}
        </div>
        <button type="submit" className="btn-primary px-3 py-1.5 text-caption" disabled={!canSend}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
