import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { OrgMember } from "../board/api";
import { useDismiss } from "../shell/useDismiss";
import type { TimeEntry } from "./api";
import { formatDuration, formatInstant } from "./files";

function TimeLogDialog({
  open,
  entries,
  members,
  timeZone,
  onClose,
}: {
  open: boolean;
  entries: TimeEntry[];
  members: OrgMember[];
  timeZone: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("task");
  const nameById = new Map(members.map((member) => [member.userId, member.name]));
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    onClose();
  }, [onClose]);
  useDismiss(open, close, rootRef);

  if (!open) {
    return null;
  }

  return createPortal(
    <div
      ref={rootRef}
      data-overlay-root
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <button type="button" className="absolute inset-0 bg-neutral-900/20" aria-label={t("close")} onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="time-log-title"
        className="relative z-10 flex max-h-[min(80vh,32rem)] w-full max-w-lg flex-col border border-neutral-200 bg-white"
      >
        <header className="flex shrink-0 items-center justify-between border-b border-neutral-200 px-3 py-2">
          <h3 id="time-log-title" className="text-label font-medium text-neutral-900">
            {t("viewTimeLog")}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-caption font-medium text-neutral-700 hover:text-neutral-900"
          >
            {t("close")}
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {entries.length === 0 ? (
            <p className="text-caption text-neutral-500">{t("timeEmpty")}</p>
          ) : (
            <ul className="space-y-1">
              {entries.map((entry) => (
                <li
                  key={entry.id}
                  className="border border-neutral-200 bg-white px-2 py-1.5 text-caption text-neutral-700"
                >
                  <span className="font-medium text-neutral-900">
                    {nameById.get(entry.userId) ?? t("byUser", { name: entry.userId.slice(0, 8) })}
                  </span>
                  {" · "}
                  {formatInstant(entry.startedAt, timeZone)}
                  {entry.durationSeconds != null ? ` · ${formatDuration(entry.durationSeconds)}` : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function LogTimeDialog({
  open,
  pending,
  runningOnThis,
  runningElsewhereTitle,
  elapsedSeconds,
  onClose,
  onStart,
  onStop,
  onStopOther,
  onManual,
}: {
  open: boolean;
  pending: boolean;
  runningOnThis: boolean;
  runningElsewhereTitle: string | null;
  elapsedSeconds: number;
  onClose: () => void;
  onStart: () => Promise<void>;
  onStop: () => Promise<void>;
  onStopOther: () => Promise<void>;
  onManual: (startedAt: string, endedAt: string, billable: boolean) => Promise<void>;
}) {
  const { t } = useTranslation("task");
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    onClose();
  }, [onClose]);
  useDismiss(open, close, rootRef);
  const [startedAt, setStartedAt] = useState("");
  const [endedAt, setEndedAt] = useState("");
  const [billable, setBillable] = useState(true);

  useEffect(() => {
    if (!open) {
      setStartedAt("");
      setEndedAt("");
      setBillable(true);
    }
  }, [open]);

  if (!open) {
    return null;
  }

  return createPortal(
    <div
      ref={rootRef}
      data-overlay-root
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <button type="button" className="absolute inset-0 bg-neutral-900/20" aria-label={t("close")} onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="log-time-title"
        className="relative z-10 flex max-h-[min(80vh,36rem)] w-full max-w-md flex-col border border-neutral-200 bg-white"
      >
        <header className="flex shrink-0 items-center justify-between border-b border-neutral-200 px-3 py-2">
          <h3 id="log-time-title" className="text-label font-medium text-neutral-900">
            {t("logTimeDialogTitle")}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-caption font-medium text-neutral-700 hover:text-neutral-900"
          >
            {t("close")}
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3">
          <div className="space-y-2">
            <p className="text-caption font-medium text-neutral-500">{t("timerSectionTitle")}</p>
            {runningOnThis ? (
              <div className="flex items-center justify-between gap-2 border border-neutral-200 bg-white px-2 py-2">
                <p className="text-body text-neutral-900">
                  {t("timerRunningHere")} · {formatDuration(elapsedSeconds)}
                </p>
                <button
                  type="button"
                  disabled={pending}
                  className="btn-primary px-2.5 py-1 text-caption"
                  onClick={() => {
                    void onStop().then(() => onClose());
                  }}
                >
                  {t("timerStop")}
                </button>
              </div>
            ) : runningElsewhereTitle !== null ? (
              <div className="space-y-2 border border-neutral-200 bg-white px-2 py-2">
                <p className="text-body text-neutral-700">
                  {runningElsewhereTitle
                    ? t("timerRunningElsewhere", { title: runningElsewhereTitle })
                    : t("timerRunningElsewhereUnknown")}
                </p>
                <button
                  type="button"
                  disabled={pending}
                  className="btn-primary px-2.5 py-1 text-caption"
                  onClick={() => {
                    void onStopOther();
                  }}
                >
                  {t("timerStopOther")}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={pending}
                className="btn-primary px-2.5 py-1 text-caption"
                onClick={() => {
                  void onStart().then(() => onClose());
                }}
              >
                {t("timerStart")}
              </button>
            )}
          </div>

          <form
            className="space-y-2 border-t border-neutral-200 pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!startedAt || !endedAt || pending) {
                return;
              }
              void onManual(new Date(startedAt).toISOString(), new Date(endedAt).toISOString(), billable).then(
                () => {
                  setStartedAt("");
                  setEndedAt("");
                  setBillable(true);
                  onClose();
                },
              );
            }}
          >
            <p className="text-caption font-medium text-neutral-500">{t("manualSectionTitle")}</p>
            <label className="block text-caption text-neutral-700">
              {t("manualStart")}
              <input
                type="datetime-local"
                value={startedAt}
                onChange={(event) => setStartedAt(event.target.value)}
                className="field mt-1 w-full"
              />
            </label>
            <label className="block text-caption text-neutral-700">
              {t("manualEnd")}
              <input
                type="datetime-local"
                value={endedAt}
                onChange={(event) => setEndedAt(event.target.value)}
                className="field mt-1 w-full"
              />
            </label>
            <label className="flex items-center gap-2 text-caption text-neutral-700">
              <input type="checkbox" checked={billable} onChange={(event) => setBillable(event.target.checked)} />
              {t("manualBillable")}
            </label>
            <button
              type="submit"
              disabled={pending || !startedAt || !endedAt}
              className="btn-primary px-2.5 py-1 text-caption"
            >
              {t("manualSubmit")}
            </button>
          </form>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function TimeSection({
  entries,
  members,
  timeZone,
  canWrite,
  runningOnThis,
  runningElsewhereTitle,
  elapsedSeconds,
  pending,
  error,
  hideTitle = false,
  onStart,
  onStop,
  onStopOther,
  onManual,
}: {
  entries: TimeEntry[];
  members: OrgMember[];
  timeZone: string;
  canWrite: boolean;
  runningOnThis: boolean;
  runningElsewhereTitle: string | null;
  elapsedSeconds: number;
  pending: boolean;
  error?: string;
  hideTitle?: boolean;
  onStart: () => Promise<void>;
  onStop: () => Promise<void>;
  onStopOther: () => Promise<void>;
  onManual: (startedAt: string, endedAt: string, billable: boolean) => Promise<void>;
}) {
  const { t } = useTranslation("task");
  const [logOpen, setLogOpen] = useState(false);
  const [entryOpen, setEntryOpen] = useState(false);

  return (
    <section className={hideTitle ? "space-y-2" : "section-well"}>
      {hideTitle ? null : <h3 className="text-label font-medium text-neutral-900">{t("timeTitle")}</h3>}
      {canWrite && runningOnThis ? (
        <div className="flex items-center justify-between gap-2 border border-neutral-200 bg-white px-2 py-2">
          <p className="text-body text-neutral-900">
            {t("timerRunningHere")} · {formatDuration(elapsedSeconds)}
          </p>
          <button
            type="button"
            disabled={pending}
            className="btn-primary px-2.5 py-1 text-caption"
            onClick={() => {
              void onStop();
            }}
          >
            {t("timerStop")}
          </button>
        </div>
      ) : null}
      {canWrite && !runningOnThis && runningElsewhereTitle !== null ? (
        <div className="space-y-2 border border-neutral-200 bg-white px-2 py-2">
          <p className="text-body text-neutral-700">
            {runningElsewhereTitle
              ? t("timerRunningElsewhere", { title: runningElsewhereTitle })
              : t("timerRunningElsewhereUnknown")}
          </p>
          <button
            type="button"
            disabled={pending}
            className="btn-primary px-2.5 py-1 text-caption"
            onClick={() => {
              void onStopOther();
            }}
          >
            {t("timerStopOther")}
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="mt-2 text-caption text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className={`flex flex-wrap gap-x-3 gap-y-1 ${hideTitle || canWrite ? "mt-2" : "mt-2"}`}>
        {canWrite ? (
          <button
            type="button"
            className="text-caption font-medium text-brand-500 hover:text-brand-600"
            onClick={(event) => {
              event.stopPropagation();
              setEntryOpen(true);
            }}
          >
            {t("logTimeOpen")}
          </button>
        ) : null}
        <button
          type="button"
          className="text-caption font-medium text-brand-500 hover:text-brand-600"
          onClick={(event) => {
            event.stopPropagation();
            setLogOpen(true);
          }}
        >
          {t("viewTimeLog")}
          {entries.length > 0 ? ` (${entries.length})` : ""}
        </button>
      </div>
      <LogTimeDialog
        open={entryOpen}
        pending={pending}
        runningOnThis={runningOnThis}
        runningElsewhereTitle={runningElsewhereTitle}
        elapsedSeconds={elapsedSeconds}
        onClose={() => setEntryOpen(false)}
        onStart={onStart}
        onStop={onStop}
        onStopOther={onStopOther}
        onManual={onManual}
      />
      <TimeLogDialog
        open={logOpen}
        entries={entries}
        members={members}
        timeZone={timeZone}
        onClose={() => setLogOpen(false)}
      />
    </section>
  );
}

export function totalLoggedSeconds(
  entries: { durationSeconds: number | null }[],
  runningElapsed = 0,
): number {
  const stored = entries.reduce((sum, entry) => sum + (entry.durationSeconds ?? 0), 0);
  return stored + runningElapsed;
}

export function useElapsedSeconds(startedAt: string | null, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !startedAt) {
      return;
    }
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active, startedAt]);
  if (!active || !startedAt) {
    return 0;
  }
  return Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000));
}
