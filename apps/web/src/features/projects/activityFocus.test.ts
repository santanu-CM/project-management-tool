import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activityFocusTarget, mergeTaskFocusParams } from "./activityFocus.ts";

describe("activityFocusTarget", () => {
  it("maps comment.created/updated to comments tab with metadata.commentId", () => {
    assert.deepEqual(
      activityFocusTarget({
        id: "audit-1",
        action: "comment.created",
        metadata: { commentId: "comment-9" },
      }),
      { focusTab: "comments", focusId: "comment-9" },
    );
    assert.deepEqual(
      activityFocusTarget({
        id: "audit-2",
        action: "comment.updated",
        metadata: { commentId: "comment-9" },
      }),
      { focusTab: "comments", focusId: "comment-9" },
    );
  });

  it("falls back to history when comment metadata is missing", () => {
    assert.deepEqual(
      activityFocusTarget({ id: "audit-3", action: "comment.created", metadata: {} }),
      { focusTab: "history", focusId: "audit-3" },
    );
  });

  it("maps comment.deleted and other actions to history with audit id", () => {
    assert.deepEqual(
      activityFocusTarget({
        id: "audit-4",
        action: "comment.deleted",
        metadata: { commentId: "comment-gone" },
      }),
      { focusTab: "history", focusId: "audit-4" },
    );
    assert.deepEqual(
      activityFocusTarget({ id: "audit-5", action: "task.moved", metadata: {} }),
      { focusTab: "history", focusId: "audit-5" },
    );
  });
});

describe("mergeTaskFocusParams", () => {
  it("merges task and focus onto current params without dropping others", () => {
    const current = new URLSearchParams("tab=activities&list=abc");
    const next = mergeTaskFocusParams(current, "task-1", {
      focusTab: "history",
      focusId: "audit-9",
    });
    assert.equal(next.get("tab"), "activities");
    assert.equal(next.get("list"), "abc");
    assert.equal(next.get("task"), "task-1");
    assert.equal(next.get("focusTab"), "history");
    assert.equal(next.get("focusId"), "audit-9");
    assert.equal(next.get("subtask"), null);
  });

  it("clears subtask when opening a focused task", () => {
    const current = new URLSearchParams("task=old&subtask=child");
    const next = mergeTaskFocusParams(current, "task-2", {
      focusTab: "comments",
      focusId: "c-1",
    });
    assert.equal(next.get("task"), "task-2");
    assert.equal(next.get("subtask"), null);
  });
});
