import { describe, expect, it } from "vitest";
import { createMemoryAudits, jsonObject } from "./audit.js";

describe("audit helpers", () => {
  it("treats only plain objects as metadata", () => {
    expect(jsonObject({ field: "title" })).toEqual({ field: "title" });
    expect(jsonObject(["x"])).toEqual({});
    expect(jsonObject(null)).toEqual({});
    expect(jsonObject("nope")).toEqual({});
  });

  it("lists task history newest-first and omits rows without that task_id", async () => {
    const audits = createMemoryAudits();
    await audits.write({
      orgId: "org-a",
      actorUserId: "u1",
      action: "support_access.org_viewed",
      resourceType: "organization",
      resourceId: "org-a",
      taskId: null,
    });
    await audits.write({
      orgId: "org-a",
      actorUserId: "u1",
      action: "task.created",
      resourceType: "task",
      resourceId: "task-1",
      taskId: "task-1",
      metadata: { title: "One" },
    });
    await audits.write({
      orgId: "org-b",
      actorUserId: "u2",
      action: "task.created",
      resourceType: "task",
      resourceId: "task-1",
      taskId: "task-1",
      metadata: { title: "Leak" },
    });
    await audits.write({
      orgId: "org-a",
      actorUserId: "u1",
      action: "task.updated",
      resourceType: "task",
      resourceId: "task-1",
      taskId: "task-1",
      metadata: { changes: [{ field: "title" }] },
    });
    const history = audits.listTask("org-a", "task-1");
    expect(history.map((row) => row.action)).toEqual(["task.updated", "task.created"]);
    expect(history.every((row) => row.orgId === "org-a" && row.taskId === "task-1")).toBe(true);
  });
});
