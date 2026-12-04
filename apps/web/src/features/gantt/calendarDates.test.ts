import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  dueDateFromExclusiveEnd,
  exclusiveEndFromDueDate,
  formatCalendarDateLocal,
  inclusiveDurationDays,
  parseCalendarDateLocal,
} from "./calendarDates.ts";

describe("gantt calendarDates", () => {
  it("round-trips YYYY-MM-DD without UTC shift", () => {
    const parsed = parseCalendarDateLocal("2026-09-23");
    assert.ok(parsed);
    assert.equal(formatCalendarDateLocal(parsed), "2026-09-23");
  });

  it("keeps calendar day west of UTC (unlike Date.parse ISO date)", () => {
    const localParsed = parseCalendarDateLocal("2026-01-01")!;
    assert.equal(formatCalendarDateLocal(localParsed), "2026-01-01");
  });

  it("maps inclusive dueDate to exclusive SVAR end and back", () => {
    const end = exclusiveEndFromDueDate("2026-09-23")!;
    assert.equal(formatCalendarDateLocal(end), "2026-09-24");
    assert.equal(dueDateFromExclusiveEnd(end), "2026-09-23");
  });

  it("computes inclusive duration", () => {
    assert.equal(inclusiveDurationDays("2026-09-01", "2026-09-01"), 1);
    assert.equal(inclusiveDurationDays("2026-09-01", "2026-09-03"), 3);
  });
});
