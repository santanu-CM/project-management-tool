import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProofAnnotation } from "./api";
import {
  boxFromCorners,
  canDeleteAnnotation,
  canEditAnnotation,
  canResolveAnnotation,
  moveCursor,
  nextZoom,
  pointFromClient,
  popoverSide,
  isPdfProofContentType,
  isTaskFileProofable,
  proofEventInvalidations,
  visibleAnnotations,
} from "./proofHelpers";

const ORG = "org-a";
const bounds = { left: 100, top: 50, width: 400, height: 200 };

function annotation(overrides: Partial<ProofAnnotation> = {}): ProofAnnotation {
  return {
    id: "a1",
    attachmentId: "f1",
    number: 1,
    kind: "pin",
    page: 1,
    x: 0.5,
    y: 0.5,
    width: 0,
    height: 0,
    body: "note",
    author: { id: "u-author", name: "Author" },
    resolvedAt: null,
    resolvedBy: null,
    createdAt: "2026-10-08T12:00:00.000Z",
    updatedAt: "2026-10-08T12:00:00.000Z",
    ...overrides,
  };
}

describe("pointFromClient", () => {
  it("normalizes against the rendered image box", () => {
    assert.deepEqual(pointFromClient(bounds, 200, 100), { x: 0.25, y: 0.25 });
    assert.deepEqual(pointFromClient(bounds, 500, 250), { x: 1, y: 1 });
  });

  it("clamps points outside the image and survives a zero-size box", () => {
    assert.deepEqual(pointFromClient(bounds, 0, 999), { x: 0, y: 1 });
    assert.deepEqual(pointFromClient({ left: 0, top: 0, width: 0, height: 0 }, 5, 5), { x: 0, y: 0 });
  });

  it("gives the same normalized point at any zoom", () => {
    const zoomed = { left: 100, top: 50, width: 800, height: 400 };
    assert.deepEqual(pointFromClient(zoomed, 300, 150), pointFromClient(bounds, 200, 100));
  });
});

describe("boxFromCorners", () => {
  it("orders corners and keeps the box on the image", () => {
    assert.deepEqual(boxFromCorners({ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.1 }), {
      x: 0.2,
      y: 0.1,
      width: 0.4,
      height: 0.6,
    });
  });

  it("returns null for a stray click-sized box", () => {
    assert.equal(boxFromCorners({ x: 0.5, y: 0.5 }, { x: 0.505, y: 0.6 }), null);
  });

  it("never lets x + width pass 1", () => {
    const box = boxFromCorners({ x: 0.7, y: 0.2 }, { x: 1, y: 0.5 });
    assert.ok(box);
    assert.ok(box.x + box.width <= 1);
  });
});

describe("moveCursor, zoom and popover placement", () => {
  it("moves by 2% (10% with Shift) and clamps", () => {
    assert.deepEqual(moveCursor({ x: 0.5, y: 0.5 }, "ArrowRight", false), { x: 0.52, y: 0.5 });
    assert.deepEqual(moveCursor({ x: 0.5, y: 0.05 }, "ArrowUp", true), { x: 0.5, y: 0 });
    assert.equal(moveCursor({ x: 0.5, y: 0.5 }, "Enter", false), null);
  });

  it("steps through zoom levels and stops at the ends", () => {
    assert.equal(nextZoom(1, 1), 1.5);
    assert.equal(nextZoom(1, -1), 0.75);
    assert.equal(nextZoom(3, 1), 3);
    assert.equal(nextZoom(0.5, -1), 0.5);
  });

  it("opens the popover toward the wider side of the image", () => {
    assert.equal(popoverSide({ x: 0.2, y: 0.9 }), "right");
    assert.equal(popoverSide({ x: 0.5, y: 0.1 }), "right");
    assert.equal(popoverSide({ x: 0.6, y: 0.2 }), "left");
  });
});

describe("task file proof types", () => {
  it("allows images and PDFs for proofing", () => {
    assert.equal(isTaskFileProofable("image/png"), true);
    assert.equal(isTaskFileProofable("application/pdf"), true);
    assert.equal(isTaskFileProofable("text/plain"), false);
    assert.equal(isPdfProofContentType("application/pdf"), true);
    assert.equal(isPdfProofContentType("image/png"), false);
  });
});

describe("annotation permissions", () => {
  const row = annotation();
  const memberPerms = { canAnnotate: true, canModerate: false, canResolveAny: true };
  const clientPerms = { canAnnotate: true, canModerate: false, canResolveAny: false };
  const managerPerms = { canAnnotate: true, canModerate: true, canResolveAny: true };

  it("lets only the author edit", () => {
    assert.equal(canEditAnnotation(row, "u-author"), true);
    assert.equal(canEditAnnotation(row, "u-other"), false);
    assert.equal(canEditAnnotation(row, null), false);
  });

  it("lets the author or a moderator delete", () => {
    assert.equal(canDeleteAnnotation(row, "u-author", clientPerms), true);
    assert.equal(canDeleteAnnotation(row, "u-other", memberPerms), false);
    assert.equal(canDeleteAnnotation(row, "u-other", managerPerms), true);
  });

  it("lets the author or admin/manager/member resolve; not another client", () => {
    assert.equal(canResolveAnnotation(row, "u-author", clientPerms), true);
    assert.equal(canResolveAnnotation(row, "u-other", clientPerms), false);
    assert.equal(canResolveAnnotation(row, "u-other", memberPerms), true);
  });

  it("hides resolved annotations unless asked", () => {
    const rows = [row, annotation({ id: "a2", resolvedAt: "2026-10-08T13:00:00.000Z" })];
    assert.deepEqual(
      visibleAnnotations(rows, false).map((r) => r.id),
      ["a1"],
    );
    assert.equal(visibleAnnotations(rows, true).length, 2);
  });
});

describe("proofEventInvalidations", () => {
  const payload = { orgId: ORG, projectId: "p1", taskId: "t1", attachmentId: "f1" };

  it("refreshes annotations and history on proof_annotation_changed", () => {
    assert.deepEqual(proofEventInvalidations({ name: "proof_annotation_changed", payload }, ORG), [
      ["proof-annotations", ORG, "p1", "t1", "f1"],
      ["task-history", ORG, "p1", "t1"],
    ]);
  });

  it("refreshes files, history, and proof queries on proof_file_uploaded", () => {
    assert.deepEqual(
      proofEventInvalidations({ name: "proof_file_uploaded", payload: { ...payload, proofRootId: "root1" } }, ORG),
      [
        ["attachments", ORG, "p1", "t1"],
        ["task-history", ORG, "p1", "t1"],
        ["proof", ORG, "p1", "t1", "f1"],
        ["proof", ORG, "p1", "t1", "root1"],
      ],
    );
  });

  it("ignores other orgs, other events and incomplete payloads", () => {
    assert.deepEqual(
      proofEventInvalidations({ name: "proof_file_uploaded", payload: { ...payload, orgId: "org-b" } }, ORG),
      [],
    );
    assert.deepEqual(proofEventInvalidations({ name: "task_assigned", payload }, ORG), []);
    assert.deepEqual(proofEventInvalidations({ name: "proof_annotation_changed", payload: { orgId: ORG } }, ORG), []);
  });
});
