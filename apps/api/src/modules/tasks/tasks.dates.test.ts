import { describe, expect, it } from "vitest";
import { calendarDateSchema, isRealCalendarDate } from "./tasks.dates.js";

describe("calendar date validation", () => {
  it("accepts real dates including leap days", () => {
    expect(isRealCalendarDate("2026-11-14")).toBe(true);
    expect(isRealCalendarDate("2028-02-29")).toBe(true);
  });

  it("rejects impossible months and days instead of rolling over", () => {
    for (const value of ["2026-13-01", "2026-00-10", "2026-02-30", "2026-04-31", "2027-02-29", "2026-1-1"]) {
      expect(isRealCalendarDate(value)).toBe(false);
      expect(calendarDateSchema.safeParse(value).success).toBe(false);
    }
  });
});
