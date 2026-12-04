import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { draftUploadsToDeleteOnEditEnd } from "./commentEdit.ts";

describe("draftUploadsToDeleteOnEditEnd", () => {
  it("does not delete drafts after save (linked by PATCH)", () => {
    assert.deepEqual(draftUploadsToDeleteOnEditEnd("save", ["a", "b"]), []);
  });

  it("deletes unlinked drafts on cancel", () => {
    assert.deepEqual(draftUploadsToDeleteOnEditEnd("cancel", ["a", "b"]), ["a", "b"]);
  });
});
