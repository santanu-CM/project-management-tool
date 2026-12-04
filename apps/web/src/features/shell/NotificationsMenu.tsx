import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  unreadNotificationCount,
  type AppNotification,
} from "../notifications/api";
import { useRealtimeNotifications } from "../realtime/useRealtimeNotifications";
import { useOrg } from "./OrgContext";
import { useDismiss } from "./useDismiss";

function notificationsKey(orgId: string) {
  return ["notifications", orgId] as const;
}

function unreadKey(orgId: string) {
  return ["notifications-unread", orgId] as const;
}

function formatRelative(iso: string, locale: string) {
  const then = new Date(iso).getTime();
  const diffSec = Math.round((then - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const abs = Math.abs(diffSec);
  if (abs < 60) {
    return rtf.format(diffSec, "second");
  }
  if (abs < 3600) {
    return rtf.format(Math.round(diffSec / 60), "minute");
  }
  if (abs < 86400) {
    return rtf.format(Math.round(diffSec / 3600), "hour");
  }
  return rtf.format(Math.round(diffSec / 86400), "day");
}

function notificationCopy(
  t: (
    key: string,
    options?: { title?: string; project?: string; author?: string },
  ) => string,
  row: AppNotification,
) {
  const project = row.payload.projectName || t("notificationUnknownProject");
  if (row.type === "mention") {
    const title = row.payload.discussionTitle || t("notificationUnknownDiscussion");
    const author = row.payload.authorName || t("notificationUnknownAuthor");
    return t("notificationMention", { author, title, project });
  }
  if (row.type === "discussion_message") {
    const title = row.payload.discussionTitle || t("notificationUnknownDiscussion");
    const author = row.payload.authorName || t("notificationUnknownAuthor");
    return t("notificationDiscussionMessage", { author, title, project });
  }
  const title = row.payload.title || t("notificationUnknownTask");
  if (row.type === "due_date") {
    if (row.payload.kind === "due_tomorrow") {
      return t("notificationDueTomorrow", { title, project });
    }
    if (row.payload.kind === "overdue") {
      return t("notificationOverdue", { title, project });
    }
    return t("notificationDueToday", { title, project });
  }
  return t("notificationTaskAssigned", { title, project });
}

export function NotificationsMenu() {
  const { t, i18n } = useTranslation("common");
  const navigate = useNavigate();
  const location = useLocation();
  const [, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { accessToken, user } = useAuth();
  const { orgId } = useOrg();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef);

  const invalidate = useCallback(() => {
    if (!orgId) {
      return;
    }
    void queryClient.invalidateQueries({ queryKey: notificationsKey(orgId) });
    void queryClient.invalidateQueries({ queryKey: unreadKey(orgId) });
  }, [orgId, queryClient]);

  useRealtimeNotifications({
    accessToken,
    orgId,
    userId: user?.id ?? null,
    enabled: Boolean(accessToken && orgId && user?.id),
    onPersonalNotification: invalidate,
  });

  const listQuery = useQuery({
    queryKey: notificationsKey(orgId ?? ""),
    queryFn: () => listNotifications(accessToken!, orgId!),
    enabled: Boolean(accessToken && orgId && open),
  });

  const unreadQuery = useQuery({
    queryKey: unreadKey(orgId ?? ""),
    queryFn: () => unreadNotificationCount(accessToken!, orgId!),
    enabled: Boolean(accessToken && orgId),
    refetchInterval: open ? false : 60_000,
  });

  const markReadMutation = useMutation({
    mutationFn: (id: string) => markNotificationRead(accessToken!, orgId!, id),
    onSuccess: () => invalidate(),
  });

  const markAllMutation = useMutation({
    mutationFn: () => markAllNotificationsRead(accessToken!, orgId!),
    onSuccess: () => invalidate(),
  });

  const unread = unreadQuery.data?.count ?? 0;
  const notifications = listQuery.data?.notifications ?? [];

  const openBell = () => {
    setOpen((value) => {
      const next = !value;
      if (next && orgId) {
        void queryClient.invalidateQueries({ queryKey: notificationsKey(orgId) });
        void queryClient.invalidateQueries({ queryKey: unreadKey(orgId) });
      }
      return next;
    });
  };

  const onClickNotification = async (row: AppNotification) => {
    if (!row.readAt) {
      try {
        await markReadMutation.mutateAsync(row.id);
      } catch {
        // Still navigate even if mark-read fails.
      }
    }
    setOpen(false);
    const { projectId, taskId, discussionId } = row.payload;
    if (projectId && discussionId) {
      navigate(`/projects/${projectId}/discussion/${discussionId}`);
      return;
    }
    if (projectId && taskId) {
      const inProject = location.pathname.startsWith(`/projects/${projectId}/`);
      if (inProject) {
        setSearchParams(
          (current) => {
            const next = new URLSearchParams(current);
            next.set("task", taskId);
            next.delete("subtask");
            next.delete("focusTab");
            next.delete("focusId");
            return next;
          },
          { replace: false },
        );
      } else {
        navigate(`/projects/${projectId}/tasks/board?task=${encodeURIComponent(taskId)}`);
      }
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("notificationsLabel")}
        onClick={openBell}
        className="relative flex h-9 w-9 items-center justify-center border border-neutral-200 text-neutral-700 hover:bg-neutral-50"
      >
        <BellIcon />
        {unread > 0 ? (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center bg-brand-500 px-1 text-[10px] font-medium text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={t("notificationsLabel")}
          className="absolute right-0 z-20 mt-1 w-80 border border-neutral-200 bg-white shadow-sm"
        >
          <div className="flex items-center justify-between border-b border-neutral-100 px-4 py-3">
            <p className="text-label font-medium text-neutral-900">{t("notificationsLabel")}</p>
            {unread > 0 ? (
              <button
                type="button"
                className="text-caption text-brand-500 hover:underline"
                onClick={() => markAllMutation.mutate()}
                disabled={markAllMutation.isPending}
              >
                {t("notificationsMarkAllRead")}
              </button>
            ) : null}
          </div>
          <div className="max-h-80 overflow-auto">
            {listQuery.isPending ? (
              <p className="px-4 py-6 text-body text-neutral-700">{t("loading")}</p>
            ) : listQuery.isError ? (
              <p className="px-4 py-6 text-body text-danger-600">{t("notificationsLoadFailed")}</p>
            ) : notifications.length === 0 ? (
              <p className="px-4 py-6 text-body text-neutral-700">{t("notificationsEmpty")}</p>
            ) : (
              <ul>
                {notifications.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      onClick={() => void onClickNotification(row)}
                      className={`flex w-full flex-col gap-1 border-b border-neutral-50 px-4 py-3 text-left hover:bg-neutral-50 ${
                        row.readAt ? "bg-white" : "bg-brand-50"
                      }`}
                    >
                      <span className="text-body text-neutral-900">{notificationCopy(t, row)}</span>
                      <span className="text-caption text-neutral-500">
                        {formatRelative(row.createdAt, i18n.language)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {markAllMutation.isError ? (
            <p className="border-t border-neutral-100 px-4 py-2 text-caption text-danger-600">
              {t("notificationsMarkAllFailed")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function BellIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6 9a6 6 0 1 1 12 0c0 3.5 1.5 5.5 2 6H4c.5-.5 2-2.5 2-6Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M10 18a2 2 0 0 0 4 0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
