import { z } from "zod";

/** True when the runtime recognises `value` as an IANA time zone (e.g. "Asia/Kolkata"). */
export function isValidTimeZone(value: string): boolean {
  if (!value || value.length > 64) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, "Must be a valid IANA time zone");
