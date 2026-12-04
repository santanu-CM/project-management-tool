import { describe, expect, it } from "vitest";
import { wouldCreateCycle } from "./dependencies.cycle.js";

describe("wouldCreateCycle", () => {
  it("rejects self-edge", () => {
    expect(wouldCreateCycle([], "a", "a")).toBe(true);
  });

  it("allows first edge", () => {
    expect(wouldCreateCycle([], "a", "b")).toBe(false);
  });

  it("detects direct mutual cycle A->B then B->A", () => {
    expect(wouldCreateCycle([{ predecessorId: "a", successorId: "b" }], "b", "a")).toBe(true);
  });

  it("detects longer cycle A->B->C->A", () => {
    const edges = [
      { predecessorId: "a", successorId: "b" },
      { predecessorId: "b", successorId: "c" },
    ];
    expect(wouldCreateCycle(edges, "c", "a")).toBe(true);
  });

  it("allows branching without cycle", () => {
    const edges = [
      { predecessorId: "a", successorId: "b" },
      { predecessorId: "a", successorId: "c" },
    ];
    expect(wouldCreateCycle(edges, "b", "d")).toBe(false);
    expect(wouldCreateCycle(edges, "c", "d")).toBe(false);
  });
});
