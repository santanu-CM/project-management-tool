import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DiscussionMessage, ReactionSummary } from "./api.ts";
import { applyReactionChange, patchMessageReactions, REACTION_TYPES } from "./reactionHelpers.ts";

describe("applyReactionChange", () => {
  it("adds a new type in fixed order and increments an existing one", () => {
    const start: ReactionSummary[] = [{ type: "eyes", count: 2, reactedByMe: false }];
    const withHeart = applyReactionChange(start, "heart", true);
    assert.deepEqual(withHeart, [
      { type: "heart", count: 1, reactedByMe: true },
      { type: "eyes", count: 2, reactedByMe: false },
    ]);
    assert.deepEqual(applyReactionChange(start, "eyes", true), [
      { type: "eyes", count: 3, reactedByMe: true },
    ]);
  });

  it("is a no-op when the caller already reacted, or removes a reaction they never made", () => {
    const mine: ReactionSummary[] = [{ type: "check", count: 1, reactedByMe: true }];
    assert.equal(applyReactionChange(mine, "check", true), mine);
    const theirs: ReactionSummary[] = [{ type: "check", count: 1, reactedByMe: false }];
    assert.equal(applyReactionChange(theirs, "check", false), theirs);
    assert.equal(applyReactionChange([], "laugh", false).length, 0);
  });

  it("decrements on remove and drops a chip at zero", () => {
    const shared: ReactionSummary[] = [
      { type: "thumbs_up", count: 2, reactedByMe: true },
      { type: "laugh", count: 1, reactedByMe: true },
    ];
    assert.deepEqual(applyReactionChange(shared, "thumbs_up", false), [
      { type: "thumbs_up", count: 1, reactedByMe: false },
      { type: "laugh", count: 1, reactedByMe: true },
    ]);
    assert.deepEqual(applyReactionChange(shared, "laugh", false), [
      { type: "thumbs_up", count: 2, reactedByMe: true },
    ]);
  });

  it("keeps all six types ordered when added in reverse", () => {
    let reactions: ReactionSummary[] = [];
    for (const type of [...REACTION_TYPES].reverse()) {
      reactions = applyReactionChange(reactions, type, true);
    }
    assert.deepEqual(
      reactions.map((reaction) => reaction.type),
      [...REACTION_TYPES],
    );
  });
});

describe("patchMessageReactions", () => {
  const message = (id: string, reactions: ReactionSummary[]): DiscussionMessage => ({
    id,
    orgId: "o",
    discussionId: "d",
    parentMessageId: null,
    authorId: "u",
    body: id,
    createdAt: "2026-09-30T00:00:00.000Z",
    updatedAt: "2026-09-30T00:00:00.000Z",
    author: { id: "u", name: "U" },
    reactions,
  });

  it("updates only the target message across pages", () => {
    const data = {
      pages: [
        { messages: [message("a", [])], nextCursor: "c" },
        { messages: [message("b", [])], nextCursor: null },
      ],
      pageParams: [null, "c"],
    };
    const next = patchMessageReactions(data, "b", (r) => applyReactionChange(r, "heart", true));
    assert.deepEqual(next?.pages[1]?.messages[0]?.reactions, [
      { type: "heart", count: 1, reactedByMe: true },
    ]);
    assert.equal(next?.pages[0]?.messages[0], data.pages[0]?.messages[0]);
    assert.equal(patchMessageReactions(undefined, "b", (r) => r), undefined);
  });
});
