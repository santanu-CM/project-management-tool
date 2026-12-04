import type { TFunction } from "i18next";
import { ApiError } from "../../lib/api";

export function fieldMessage(t: TFunction<"auth">, key?: string): string | undefined {
  if (!key) {
    return undefined;
  }
  return t(key);
}

export function apiErrorMessage(t: TFunction<"common">, error: unknown): string {
  if (error instanceof ApiError) {
    return t(`errors.${error.code}`, { defaultValue: t("errors.GENERIC") });
  }
  return t("errors.GENERIC");
}
