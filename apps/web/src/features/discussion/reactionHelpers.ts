import type { DiscussionMessage, DiscussionReactionType, ReactionSummary } from "./api";

/** Display order; matches the API's fixed order. */
export const REACTION_TYPES: readonly DiscussionReactionType[] = [
  "thumbs_up",
  "heart",
  "laugh",
  "celebrate",
  "eyes",
  "check",
];

/** Glyphs only; accessible names come from i18n (`reactions.types.*`). */
export const REACTION_EMOJI: Record<DiscussionReactionType, string> = {
  thumbs_up: "\u{1F44D}",
  heart: "\u2764\uFE0F",
  laugh: "\u{1F604}",
  celebrate: "\u{1F389}",
  eyes: "\u{1F440}",
  check: "\u2705",
};

/**
 * Optimistic summary after the caller adds or removes one reaction. A no-op
 * when the caller's state already matches (mirrors the idempotent API).
 */
export function applyReactionChange(
  reactions: ReactionSummary[],
  type: DiscussionReactionType,
  add: boolean,
): ReactionSummary[] {
  const current = reactions.find((reaction) => reaction.type === type);
  if (add) {
    if (current?.reactedByMe) return reactions;
    const next = current
      ? reactions.map((reaction) =>
          reaction.type === type
            ? { ...reaction, count: reaction.count + 1, reactedByMe: true }
            : reaction,
        )
      : [...reactions, { type, count: 1, reactedByMe: true }];
    return next.sort((a, b) => REACTION_TYPES.indexOf(a.type) - REACTION_TYPES.indexOf(b.type));
  }
  if (!current?.reactedByMe) return reactions;
  return reactions
    .map((reaction) =>
      reaction.type === type
        ? { ...reaction, count: reaction.count - 1, reactedByMe: false }
        : reaction,
    )
    .filter((reaction) => reaction.count > 0);
}

type MessagePages = {
  pages: { messages: DiscussionMessage[]; nextCursor: string | null }[];
  pageParams: unknown[];
};

/** Replaces one message's reactions inside an infinite messages/replies cache. */
export function patchMessageReactions<T extends MessagePages>(
  data: T | undefined,
  messageId: string,
  update: (reactions: ReactionSummary[]) => ReactionSummary[],
): T | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages.map((message) =>
        message.id === messageId
          ? { ...message, reactions: update(message.reactions ?? []) }
          : message,
      ),
    })),
  };
}
