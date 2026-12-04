import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calendarDayKey, groupActivitiesByDay } from "./activityDateGroups.ts";

describe("groupActivitiesByDay", () => {
  it("groups descending entries without duplicate day keys", () => {
    const entries = [
      { id: "1", createdAt: "2026-09-25T18:00:00.000Z" },
      { id: "2", createdAt: "2026-09-25T10:00:00.000Z" },
      { id: "3", createdAt: "2026-09-24T15:00:00.000Z" },
      { id: "4", createdAt: "2026-09-23T12:00:00.000Z" },
    ];
    const groups = groupActivitiesByDay(entries, "UTC", "2026-09-25");
    assert.deepEqual(
      groups.map((g) => g.dayKey),
      ["2026-09-25", "2026-09-24", "2026-09-23"],
    );
    assert.equal(groups[0]?.kind, "today");
    assert.equal(groups[1]?.kind, "yesterday");
    assert.equal(groups[2]?.kind, "date");
    assert.deepEqual(
      groups[0]?.entries.map((e) => e.id),
      ["1", "2"],
    );
  });

  it("merges a load-more page into the last day group without reordering earlier groups", () => {
    const page1 = [
      { id: "a", createdAt: "2026-09-25T12:00:00.000Z" },
      { id: "b", createdAt: "2026-09-24T18:00:00.000Z" },
      { id: "c", createdAt: "2026-09-24T10:00:00.000Z" },
    ];
    const page2 = [
      { id: "d", createdAt: "2026-09-24T08:00:00.000Z" },
      { id: "e", createdAt: "2026-09-23T12:00:00.000Z" },
    ];
    const groups = groupActivitiesByDay([...page1, ...page2], "UTC", "2026-09-25");
    assert.deepEqual(
      groups.map((g) => g.dayKey),
      ["2026-09-25", "2026-09-24", "2026-09-23"],
    );
    assert.deepEqual(
      groups[1]?.entries.map((e) => e.id),
      ["b", "c", "d"],
    );
    const keys = groups.map((g) => g.dayKey);
    assert.equal(keys.length, new Set(keys).size);
  });

  it("calendarDayKey respects timezone day boundaries", () => {
    assert.equal(calendarDayKey("2026-09-25T02:00:00.000Z", "America/New_York"), "2026-09-24");
    assert.equal(calendarDayKey("2026-09-25T02:00:00.000Z", "UTC"), "2026-09-25");
  });
});
