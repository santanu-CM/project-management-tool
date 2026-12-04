import { useMutation } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { browserTimeZone, timeZoneOptions } from "../../lib/timezone";
import { updateTimezoneRequest } from "../auth/api";
import { useAuth } from "../auth/AuthContext";
import { apiErrorMessage } from "../auth/formErrors";
import { useDismiss } from "./useDismiss";

export function UserMenu() {
  const { t } = useTranslation("common");
  const { user, signOut, updateUser } = useAuth();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef);

  const currentZone = user?.timezone || "UTC";
  const deviceZone = useMemo(() => browserTimeZone(), []);
  const zones = useMemo(() => timeZoneOptions(currentZone, deviceZone), [currentZone, deviceZone]);

  const timezoneMutation = useMutation({
    mutationFn: (timezone: string) => updateTimezoneRequest(timezone),
    onSuccess: (data) => updateUser({ timezone: data.user.timezone }),
  });

  const initial = (user?.name ?? "?").slice(0, 1).toUpperCase();

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("userMenuLabel")}
        onClick={() => setOpen((value) => !value)}
        className="flex h-9 min-w-9 items-center justify-center border border-neutral-200 px-2 text-label font-medium text-neutral-900 hover:bg-neutral-50"
      >
        {initial}
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-20 mt-1 w-72 border border-neutral-200 bg-white py-2"
        >
          <div className="border-b border-neutral-200 px-3 pb-2">
            <p className="truncate text-body font-medium text-neutral-900">{user?.name}</p>
            <p className="truncate text-caption text-neutral-500">{user?.email}</p>
          </div>
          <div className="border-b border-neutral-200 px-3 py-2">
            <label htmlFor="user-menu-timezone" className="block text-caption text-neutral-500">
              {t("userMenuTimezone")}
            </label>
            <select
              id="user-menu-timezone"
              className="mt-1 w-full border border-neutral-200 bg-white px-2 py-1.5 text-body text-neutral-900 disabled:text-neutral-500"
              value={currentZone}
              disabled={timezoneMutation.isPending}
              onChange={(event) => timezoneMutation.mutate(event.target.value)}
            >
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
            {deviceZone !== currentZone ? (
              <button
                type="button"
                className="mt-1 text-left text-caption text-brand hover:underline disabled:text-neutral-500"
                disabled={timezoneMutation.isPending}
                onClick={() => timezoneMutation.mutate(deviceZone)}
              >
                {t("userMenuUseDeviceTimezone", { zone: deviceZone })}
              </button>
            ) : null}
            {timezoneMutation.isError ? (
              <p role="alert" className="mt-1 text-caption text-danger">
                {apiErrorMessage(t, timezoneMutation.error)}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            role="menuitem"
            className="block w-full px-3 py-2 text-left text-body text-neutral-900 hover:bg-neutral-50"
            onClick={() => void signOut()}
          >
            {t("signOut")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
