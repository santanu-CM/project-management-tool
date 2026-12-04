import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { requestRealtimeTicket } from "../notifications/api";
import { discussionProofEventInvalidations, proofEventInvalidations } from "../proofing/proofHelpers";

type RealtimeEnvelope = {
  name?: string;
  payload?: {
    orgId?: string;
    projectId?: string;
    taskId?: string;
    attachmentId?: string;
    assigneeUserId?: string;
    recipientUserId?: string;
  };
};

type Options = {
  accessToken: string | null;
  orgId: string | null;
  userId: string | null;
  enabled?: boolean;
  onPersonalNotification?: () => void;
};

/**
 * Opens SSE via a short-lived ticket. On error/close, re-requests a ticket and
 * opens a new EventSource (native reconnect would retry a dead ticket).
 * Also refreshes proofing and task Files queries on proof events, and after a
 * reconnect (events sent while disconnected are not replayed).
 */
export function useRealtimeNotifications({
  accessToken,
  orgId,
  userId,
  enabled = true,
  onPersonalNotification,
}: Options) {
  const onPersonalRef = useRef(onPersonalNotification);
  onPersonalRef.current = onPersonalNotification;
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled || !accessToken || !orgId || !userId) {
      return;
    }

    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnecting = false;

    const disconnect = () => {
      if (source) {
        source.close();
        source = null;
      }
    };

    const connect = async () => {
      if (closed) {
        return;
      }
      try {
        const { ticket } = await requestRealtimeTicket(accessToken, orgId);
        if (closed) {
          return;
        }
        disconnect();
        source = new EventSource(`/events?ticket=${encodeURIComponent(ticket)}`);
        source.onopen = () => {
          if (!reconnecting) {
            return;
          }
          reconnecting = false;
          void queryClient.invalidateQueries({ queryKey: ["proof-annotations", orgId] });
          void queryClient.invalidateQueries({ queryKey: ["discussion-proof-annotations", orgId] });
          void queryClient.invalidateQueries({ queryKey: ["attachments", orgId] });
        };
        source.onmessage = (event) => {
          let env: RealtimeEnvelope;
          try {
            env = JSON.parse(event.data) as RealtimeEnvelope;
          } catch {
            return;
          }
          const proofKeys = proofEventInvalidations(env, orgId);
          if (proofKeys.length > 0) {
            for (const queryKey of proofKeys) {
              void queryClient.invalidateQueries({ queryKey });
            }
            return;
          }
          const discussionProofKeys = discussionProofEventInvalidations(env, orgId);
          if (discussionProofKeys.length > 0) {
            for (const queryKey of discussionProofKeys) {
              void queryClient.invalidateQueries({ queryKey });
            }
            return;
          }
          const personal =
            env.name === "task_assigned" ||
            env.name === "due_date_reminder" ||
            env.name === "discussion_notify";
          if (!personal) {
            return;
          }
          const target =
            env.name === "discussion_notify"
              ? env.payload?.recipientUserId
              : env.payload?.assigneeUserId;
          if (target && target !== userId) {
            return;
          }
          onPersonalRef.current?.();
        };
        source.onerror = () => {
          disconnect();
          if (closed) {
            return;
          }
          reconnecting = true;
          retryTimer = setTimeout(() => {
            void connect();
          }, 1500);
        };
      } catch {
        if (closed) {
          return;
        }
        reconnecting = true;
        retryTimer = setTimeout(() => {
          void connect();
        }, 3000);
      }
    };

    void connect();

    return () => {
      closed = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
      }
      disconnect();
    };
  }, [accessToken, orgId, userId, enabled, queryClient]);
}
