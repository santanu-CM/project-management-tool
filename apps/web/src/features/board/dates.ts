const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Format a calendar YYYY-MM-DD as that same calendar day for every user.
 * A date-only value has no timezone, so it is rendered in UTC from a UTC
 * instant. (Rendering in the user's zone shifts the day at UTC+12 and beyond,
 * e.g. Pacific/Auckland.) `_timeZone` is kept so call sites stay unchanged.
 */
export function formatDueDate(
  dueDate: string | null,
  _timeZone?: string,
  locale = "en-US",
): string | null {
  if (!dueDate) {
    return null;
  }
  const match = CALENDAR_DATE.exec(dueDate);
  if (!match) {
    return dueDate;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcNoon = Date.UTC(year, month - 1, day, 12, 0, 0);
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(utcNoon));
}

/** Today's calendar date in the user's timezone as YYYY-MM-DD. */
export function todayCalendarDate(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "0000";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}
