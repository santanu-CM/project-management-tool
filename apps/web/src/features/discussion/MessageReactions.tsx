import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { SmilePlus } from "lucide-react";
import { useDismiss } from "../shell/useDismiss";
import {
  addReaction,
  removeReaction,
  type DiscussionMessage,
  type DiscussionReactionType,
} from "./api";
import {
  REACTION_EMOJI,
  REACTION_TYPES,
  applyReactionChange,
  patchMessageReactions,
} from "./reactionHelpers";

type MessagesPage = { messages: DiscussionMessage[]; nextCursor: string | null };

type MessageReactionsProps = {
  message: DiscussionMessage;
  /** The infinite messages or replies cache that holds `message`. */
  cacheKey: readonly unknown[];
  accessToken: string;
  orgId: string;
  projectId: string;
  discussionId: string;
  /** Write role AND topic not archived/trashed; otherwise chips are read-only. */
  canReact: boolean;
};

export function MessageReactions({
  message,
  cacheKey,
  accessToken,
  orgId,
  projectId,
  discussionId,
  canReact,
}: MessageReactionsProps) {
  const { t } = useTranslation("discussion");
  const queryClient = useQueryClient();
  const reactions = message.reactions ?? [];
  const [pickerOpen, setPickerOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const mutationKey = ["discussion-reaction", message.id] as const;

  const closePicker = useCallback(() => setPickerOpen(false), []);
  useDismiss(pickerOpen, closePicker, rootRef);

  useEffect(() => {
    if (pickerOpen) optionRefs.current[activeIndex]?.focus();
  }, [pickerOpen, activeIndex]);

  const mutation = useMutation({
    mutationKey,
    // Same-message changes run in click order, so the last click wins on the server.
    scope: { id: `discussion-reaction:${message.id}` },
    mutationFn: ({ type, add }: { type: DiscussionReactionType; add: boolean }) =>
      add
        ? addReaction(accessToken, orgId, projectId, discussionId, message.id, type)
        : removeReaction(accessToken, orgId, projectId, discussionId, message.id, type),
    onMutate: async ({ type, add }) => {
      await queryClient.cancelQueries({ queryKey: cacheKey });
      const previous = queryClient.getQueryData<InfiniteData<MessagesPage>>(cacheKey);
      queryClient.setQueryData<InfiniteData<MessagesPage>>(cacheKey, (data) =>
        patchMessageReactions(data, message.id, (current) =>
          applyReactionChange(current, type, add),
        ),
      );
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(cacheKey, context.previous);
      }
    },
    onSuccess: (result) => {
      // A queued click already applied its own optimistic state; let it settle last.
      if (queryClient.isMutating({ mutationKey }) > 1) return;
      queryClient.setQueryData<InfiniteData<MessagesPage>>(cacheKey, (data) =>
        patchMessageReactions(data, result.messageId, () => result.reactions),
      );
    },
  });

  const toggle = (type: DiscussionReactionType) => {
    const mine = reactions.find((reaction) => reaction.type === type)?.reactedByMe ?? false;
    mutation.mutate({ type, add: !mine });
  };

  const choose = (type: DiscussionReactionType) => {
    toggle(type);
    setPickerOpen(false);
    triggerRef.current?.focus();
  };

  const onPickerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = REACTION_TYPES.length - 1;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      setPickerOpen(false);
      triggerRef.current?.focus();
    } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (index === last ? 0 : index + 1));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => (index === 0 ? last : index - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(last);
    }
  };

  if (reactions.length === 0 && !canReact) {
    return null;
  }

  return (
    <div ref={rootRef} className="relative mt-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {reactions.map((reaction) => {
          const label = t(`reactions.types.${reaction.type}`);
          const name = t("reactions.chip", { label, count: reaction.count });
          return (
            <button
              key={reaction.type}
              type="button"
              aria-pressed={reaction.reactedByMe}
              aria-label={name}
              title={name}
              disabled={!canReact}
              onClick={() => toggle(reaction.type)}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption disabled:cursor-default ${
                reaction.reactedByMe
                  ? "border-brand-400 bg-brand-50 text-brand-700"
                  : "border-neutral-200 bg-white text-neutral-700 enabled:hover:bg-neutral-50"
              }`}
            >
              <span aria-hidden="true">{REACTION_EMOJI[reaction.type]}</span>
              <span aria-hidden="true">{reaction.count}</span>
            </button>
          );
        })}
        {canReact ? (
          <button
            ref={triggerRef}
            type="button"
            aria-label={t("reactions.add")}
            title={t("reactions.add")}
            aria-haspopup="true"
            aria-expanded={pickerOpen}
            onClick={() => {
              setActiveIndex(0);
              setPickerOpen((open) => !open);
            }}
            className="inline-flex items-center rounded-full p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
          >
            <SmilePlus className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      {pickerOpen ? (
        <div
          role="toolbar"
          aria-label={t("reactions.pickerLabel")}
          onKeyDown={onPickerKeyDown}
          className="absolute bottom-full left-0 z-20 mb-1 flex gap-0.5 rounded-lg border border-neutral-200 bg-white p-1 shadow-sm"
        >
          {REACTION_TYPES.map((type, index) => {
            const pressed = reactions.some((r) => r.type === type && r.reactedByMe);
            const label = t(`reactions.types.${type}`);
            return (
              <button
                key={type}
                ref={(node) => {
                  optionRefs.current[index] = node;
                }}
                type="button"
                tabIndex={index === activeIndex ? 0 : -1}
                aria-pressed={pressed}
                aria-label={label}
                title={label}
                onClick={() => choose(type)}
                onFocus={() => setActiveIndex(index)}
                className={`rounded-md px-1.5 py-1 text-body hover:bg-neutral-100 ${
                  pressed ? "bg-brand-50" : ""
                }`}
              >
                <span aria-hidden="true">{REACTION_EMOJI[type]}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      {mutation.isError ? (
        <p role="alert" className="mt-1 text-caption text-danger-600">
          {t("errors.reactFailed")}
        </p>
      ) : null}
    </div>
  );
}
