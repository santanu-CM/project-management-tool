import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  activeMentionQuery,
  filterMentionCandidates,
  membersVisibleForMentions,
  mentionIdsStillInBody,
  upsertMentionPick,
} from "./mentionHelpers.ts";

describe("activeMentionQuery", () => {
  it("detects @ at start and after whitespace", () => {
    assert.deepEqual(activeMentionQuery("@al", 3), { start: 0, query: "al" });
    assert.deepEqual(activeMentionQuery("hi @bo", 6), { start: 3, query: "bo" });
  });

  it("returns null when not in a mention token", () => {
    assert.equal(activeMentionQuery("hello", 5), null);
    assert.equal(activeMentionQuery("a@b", 3), null);
  });
});

describe("mentionIdsStillInBody", () => {
  it("keeps IDs whose @Name remains and drops removed names", () => {
    const picks = [
      { userId: "u1", name: "Ada" },
      { userId: "u2", name: "Bob" },
    ];
    assert.deepEqual(mentionIdsStillInBody("hi @Ada and @Bob", picks), ["u1", "u2"]);
    assert.deepEqual(mentionIdsStillInBody("hi @Ada only", picks), ["u1"]);
    assert.deepEqual(mentionIdsStillInBody("no mentions", picks), []);
  });

  it("dedupes duplicate picks for the same userId", () => {
    const picks = [
      { userId: "u1", name: "Ada" },
      { userId: "u1", name: "Ada" },
    ];
    assert.deepEqual(mentionIdsStillInBody("@Ada hello", picks), ["u1"]);
  });
});

describe("upsertMentionPick", () => {
  it("does not create duplicate user IDs", () => {
    const once = upsertMentionPick([], { userId: "u1", name: "Ada" });
    const twice = upsertMentionPick(once, { userId: "u1", name: "Ada" });
    assert.equal(twice.length, 1);
    assert.equal(twice[0]!.userId, "u1");
  });
});

describe("membersVisibleForMentions", () => {
  const members = [
    { userId: "u1", name: "Ada", email: "ada@x.test" },
    { userId: "u2", name: "Bob", email: "bob@x.test" },
    { userId: "u3", name: "Cara", email: "cara@x.test" },
  ];

  it("keeps every member on a public topic", () => {
    const out = membersVisibleForMentions(members, {
      visibility: "public",
      participantUserIds: ["u1"],
    });
    assert.equal(out.length, 3);
  });

  it("keeps only participants on a private topic", () => {
    const out = membersVisibleForMentions(members, {
      visibility: "private",
      participantUserIds: ["u2"],
    });
    assert.deepEqual(out.map((row) => row.userId), ["u2"]);
    assert.equal(out.length, 1);
  });
});

describe("filterMentionCandidates", () => {
  const members = [
    { userId: "self", name: "Me", email: "me@x.test" },
    { userId: "u1", name: "Ada Lovelace", email: "ada@x.test" },
    { userId: "u2", name: "Bob", email: "bob@x.test" },
  ];

  it("excludes self and filters by query", () => {
    const out = filterMentionCandidates(members, { selfUserId: "self", query: "ada" });
    assert.deepEqual(
      out.map((m) => m.userId),
      ["u1"],
    );
  });

  it("never returns self even with empty query", () => {
    const out = filterMentionCandidates(members, { selfUserId: "self", query: "" });
    assert.ok(!out.some((m) => m.userId === "self"));
    assert.equal(out.length, 2);
  });
});
