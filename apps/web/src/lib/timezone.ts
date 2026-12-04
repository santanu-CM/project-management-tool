/** The device's IANA time zone (e.g. "Asia/Kolkata"), or "UTC" if unavailable. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * Zones offered in the time-zone setting. Always includes the user's current
 * zone and the device zone, even on a runtime without Intl.supportedValuesOf.
 */
export function timeZoneOptions(current: string, device: string): string[] {
  let supported: string[] = [];
  try {
    supported = Intl.supportedValuesOf("timeZone");
  } catch {
    supported = [];
  }
  return [...new Set(["UTC", current, device, ...supported].filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
}
