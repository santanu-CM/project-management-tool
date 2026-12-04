import { z } from "zod";

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseCalendarDate(value: string): Date {
  const match = CALENDAR_DATE.exec(value);
  if (!match) {
    throw new Error("INVALID_CALENDAR_DATE");
  }
  return new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z`);
}

export function formatCalendarDate(value: Date | null): string | null {
  if (!value) {
    return null;
  }
  return value.toISOString().slice(0, 10);
}

/** True only for dates that exist: rejects 2026-13-01 and 2026-02-30 (no rollover). */
export function isRealCalendarDate(value: string): boolean {
  if (!CALENDAR_DATE.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export const calendarDateSchema = z
  .string()
  .regex(CALENDAR_DATE, "Must be YYYY-MM-DD")
  .refine(isRealCalendarDate, "Must be a real calendar date");
