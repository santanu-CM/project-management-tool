import { describe, expect, it } from "vitest";
import { compactMove, MoveAnchorError, resolveMoveIndex } from "./tasks.order.js";

describe("resolveMoveIndex", () => {
  const ids = ["a", "b", "c", "d", "e"];

  it("place:end is the true end of the full sibling set (not a loaded window)", () => {
    expect(resolveMoveIndex(ids, "a", { place: "end" })).toBe(4);
    expect(compactMove(ids, "a", resolveMoveIndex(ids, "a", { place: "end" }))).toEqual([
      "b",
      "c",
      "d",
      "e",
      "a",
    ]);
  });

  it("afterTaskId of a loaded neighbor yields the absolute compact index", () => {
    expect(resolveMoveIndex(ids, "e", { afterTaskId: "b" })).toBe(2);
    expect(compactMove(ids, "e", resolveMoveIndex(ids, "e", { afterTaskId: "b" }))).toEqual([
      "a",
      "b",
      "e",
      "c",
      "d",
    ]);
  });

  it("afterTaskId:null inserts at the start", () => {
    expect(resolveMoveIndex(ids, "c", { afterTaskId: null })).toBe(0);
    expect(compactMove(ids, "c", 0)).toEqual(["c", "a", "b", "d", "e"]);
  });

  it("beforeTaskId inserts immediately before the anchor", () => {
    expect(resolveMoveIndex(ids, "a", { beforeTaskId: "d" })).toBe(2);
    expect(compactMove(ids, "a", 2)).toEqual(["b", "c", "a", "d", "e"]);
  });

  it("rejects anchors that are not in the destination sibling set", () => {
    expect(() => resolveMoveIndex(ids, "a", { afterTaskId: "missing" })).toThrow(MoveAnchorError);
    expect(() => resolveMoveIndex(ids, "a", { beforeTaskId: "missing" })).toThrow(MoveAnchorError);
  });
});
