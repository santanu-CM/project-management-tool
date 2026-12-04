import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatDueDate, todayCalendarDate } from "./dates.ts";

describe("formatDueDate", () => {
  it("renders the same calendar day for users behind and ahead of UTC", () => {
    for (const zone of ["America/Los_Angeles", "UTC", "Asia/Kolkata", "Pacific/Auckland", "Pacific/Kiritimati"]) {
      assert.equal(formatDueDate("2026-09-01", zone), "Sep 1, 2026", zone);
      assert.equal(formatDueDate("2026-12-31", zone), "Dec 31, 2026", zone);
    }
  });

  it("returns null for no date and passes through unparseable values", () => {
    assert.equal(formatDueDate(null, "UTC"), null);
    assert.equal(formatDueDate("soon", "UTC"), "soon");
  });
});

describe("todayCalendarDate", () => {
  it("uses the user's zone for the current day", () => {
    const instant = new Date("2026-09-01T23:30:00.000Z");
    assert.equal(todayCalendarDate("America/Los_Angeles", instant), "2026-09-01");
    assert.equal(todayCalendarDate("Pacific/Auckland", instant), "2026-09-02");
  });
});
