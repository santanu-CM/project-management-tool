const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Calendar YYYY-MM-DD -> local Date at local midnight.
 * Date-only fields must not use `new Date('YYYY-MM-DD')` (UTC midnight),
 * which shifts the calendar day in timezones behind UTC.
 */
export function parseCalendarDateLocal(value: string): Date | null {
  const match = CALENDAR_DATE.exec(value);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return new Date(year, month - 1, day);
}

/** Local Date -> YYYY-MM-DD from calendar components (not UTC). */
export function formatCalendarDateLocal(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Inclusive calendar-day count between two YYYY-MM-DD strings (min 1). */
export function inclusiveDurationDays(start: string, end: string): number {
  const a = parseCalendarDateLocal(start);
  const b = parseCalendarDateLocal(end);
  if (!a || !b) {
    return 1;
  }
  const ms = b.getTime() - a.getTime();
  const days = Math.floor(ms / 86_400_000) + 1;
  return days < 1 ? 1 : days;
}

/**
 * SVAR uses exclusive end dates. Inclusive dueDate D -> exclusive end = D+1 local day.
 */
export function exclusiveEndFromDueDate(dueDate: string): Date | null {
  const due = parseCalendarDateLocal(dueDate);
  if (!due) {
    return null;
  }
  const end = new Date(due);
  end.setDate(end.getDate() + 1);
  return end;
}

/** Exclusive end Date -> inclusive dueDate YYYY-MM-DD. */
export function dueDateFromExclusiveEnd(end: Date): string {
  const due = new Date(end);
  due.setDate(due.getDate() - 1);
  return formatCalendarDateLocal(due);
}
