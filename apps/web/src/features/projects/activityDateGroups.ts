/**
 * Group a chronologically descending activity list by local calendar day.
 *
 * Invariant (cursor pagination createdAt DESC): Load-more pages only append
 * older rows. Regrouping the full flat list therefore never inserts into an
 * earlier group - a day key appears once, newest days first. A continued day
 * from page N merges into the last group when regrouped; new older days append
 * after it.
 */

export type ActivityForGrouping = {
  id: string;
  createdAt: string;
};

export type ActivityDayGroup<T extends ActivityForGrouping> = {
  dayKey: string;
  kind: "today" | "yesterday" | "date";
  entries: T[];
};

export function calendarDayKey(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.slice(0, 10);
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value ?? "0000";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

function shiftCalendarDay(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const utc = new Date(Date.UTC(y!, m! - 1, d!));
  utc.setUTCDate(utc.getUTCDate() + deltaDays);
  return utc.toISOString().slice(0, 10);
}

export function groupActivitiesByDay<T extends ActivityForGrouping>(
  entries: T[],
  timeZone: string,
  todayYmd: string,
): ActivityDayGroup<T>[] {
  const yesterdayYmd = shiftCalendarDay(todayYmd, -1);
  const groups: ActivityDayGroup<T>[] = [];

  for (const entry of entries) {
    const dayKey = calendarDayKey(entry.createdAt, timeZone);
    const last = groups[groups.length - 1];
    if (last && last.dayKey === dayKey) {
      last.entries.push(entry);
      continue;
    }
    const kind: ActivityDayGroup<T>["kind"] =
      dayKey === todayYmd ? "today" : dayKey === yesterdayYmd ? "yesterday" : "date";
    groups.push({ dayKey, kind, entries: [entry] });
  }

  return groups;
}
