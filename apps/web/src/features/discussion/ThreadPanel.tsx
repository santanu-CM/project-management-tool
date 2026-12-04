import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import {
  createReply,
  deleteMessage,
  listReplies,
  patchMessage,
  type DiscussionMessage,
} from "./api";
import { Composer, type ComposerSubmit } from "./Composer";
import { MessageItem, type MessageSave } from "./MessageItem";
import { AttachmentUrlsProvider, useAttachmentApi } from "./MessageAttachments";
import { MessageReactions } from "./MessageReactions";
import type { MentionCandidate } from "./mentionHelpers";
import { canMutateDiscussionMessage } from "./permissions";
import { messagesKey, repliesKey, subscribersKey } from "./queryKeys";

const REPLY_PAGE = 20;

type MessagesPage = { messages: DiscussionMessage[]; nextCursor: string | null };

function bumpReplyCount(
  queryClient: QueryClient,
  key: readonly unknown[],
  parentMessageId: string,
  delta: number,
) {
  queryClient.setQueryData<InfiniteData<MessagesPage>>(key, (data) =>
    data
      ? {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            messages: page.messages.map((message) =>
              message.id === parentMessageId
                ? { ...message, replyCount: Math.max(0, (message.replyCount ?? 0) + delta) }
                : message,
            ),
          })),
        }
      : data,
  );
}

type ThreadPanelProps = {
  root: DiscussionMessage;
  accessToken: string;
  orgId: string;
  projectId: string;
  discussionId: string;
  role: string | undefined;
  userId: string | null;
  timeZone: string;
  /** Write role AND topic not archived/trashed. */
  canReply: boolean;
  mentionMembers: MentionCandidate[];
};

export function ThreadPanel({
  root,
  accessToken,
  orgId,
  projectId,
  discussionId,
  role,
  userId,
  timeZone,
  canReply,
  mentionMembers,
}: ThreadPanelProps) {
  const { t } = useTranslation("discussion");
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [focusToken, setFocusToken] = useState(0);
  const replyCount = root.replyCount ?? 0;
  const threadKey = repliesKey(orgId, projectId, discussionId, root.id);

  const repliesQuery = useInfiniteQuery({
    queryKey: threadKey,
    enabled: expanded,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      listReplies(accessToken, orgId, projectId, discussionId, root.id, {
        limit: REPLY_PAGE,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const replies = useMemo(() => {
    const pages = repliesQuery.data?.pages ?? [];
    return [...pages].reverse().flatMap((page) => page.messages);
  }, [repliesQuery.data]);
  const repliesNext =
    repliesQuery.data?.pages[repliesQuery.data.pages.length - 1]?.nextCursor ?? null;

  const invalidateTopic = () => {
    void queryClient.invalidateQueries({ queryKey: ["discussions", orgId, projectId] });
    void queryClient.invalidateQueries({
      queryKey: ["discussion", orgId, projectId, discussionId],
    });
  };

  const replyMutation = useMutation({
    mutationFn: (input: ComposerSubmit) =>
      createReply(accessToken, orgId, projectId, discussionId, root.id, {
        body: input.body,
        mentionUserIds: input.mentionUserIds,
        attachmentIds: input.attachmentIds.length > 0 ? input.attachmentIds : undefined,
      }),
    onSuccess: () => {
      bumpReplyCount(queryClient, messagesKey(orgId, projectId, discussionId), root.id, 1);
      void queryClient.invalidateQueries({ queryKey: threadKey });
      void queryClient.invalidateQueries({
        queryKey: subscribersKey(orgId, projectId, discussionId),
      });
      invalidateTopic();
    },
  });

  const patchReplyMutation = useMutation({
    mutationFn: ({ messageId, ...input }: MessageSave & { messageId: string }) =>
      patchMessage(accessToken, orgId, projectId, discussionId, messageId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: threadKey });
    },
  });

  const attachmentApi = useAttachmentApi(accessToken, orgId, projectId, discussionId);

  const deleteAttachmentMutation = useMutation({
    mutationFn: (attachmentId: string) => attachmentApi.remove(attachmentId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: threadKey });
    },
  });

  const deleteReplyMutation = useMutation({
    mutationFn: (messageId: string) =>
      deleteMessage(accessToken, orgId, projectId, discussionId, messageId),
    onSuccess: () => {
      bumpReplyCount(queryClient, messagesKey(orgId, projectId, discussionId), root.id, -1);
      void queryClient.invalidateQueries({ queryKey: threadKey });
      invalidateTopic();
    },
  });

  if (replyCount === 0 && !canReply && !expanded) {
    return null;
  }

  const startReply = () => {
    setExpanded(true);
    setFocusToken((n) => n + 1);
  };

  return (
    <div className="mt-1">
      <div className="flex items-center gap-3">
        {canReply ? (
          <button
            type="button"
            className="text-caption font-medium text-neutral-500 hover:text-brand-600"
            onClick={startReply}
          >
            {t("reply")}
          </button>
        ) : null}
        {replyCount > 0 ? (
          <button
            type="button"
            className="text-caption font-medium text-brand-600 hover:underline"
            aria-expanded={expanded}
            onClick={() => {
              if (expanded) setFocusToken(0);
              setExpanded(!expanded);
            }}
          >
            {expanded ? t("hideReplies") : t("replyCount", { count: replyCount })}
          </button>
        ) : null}
      </div>

      {expanded ? (
        <div className="mt-2 border-l border-neutral-200 pl-4">
          {repliesNext ? (
            <button
              type="button"
              className="mb-2 text-caption font-medium text-neutral-600 hover:text-brand-600"
              disabled={repliesQuery.isFetchingNextPage}
              onClick={() => void repliesQuery.fetchNextPage()}
            >
              {repliesQuery.isFetchingNextPage ? t("loadingMore") : t("loadOlderReplies")}
            </button>
          ) : null}
          {repliesQuery.isLoading ? (
            <p className="text-caption text-neutral-600">{t("loading")}</p>
          ) : repliesQuery.isError ? (
            <p className="text-caption text-danger-600">{t("errors.repliesLoadFailed")}</p>
          ) : replies.length > 0 ? (
            <AttachmentUrlsProvider
              accessToken={accessToken}
              orgId={orgId}
              projectId={projectId}
              discussionId={discussionId}
              messages={replies}
            >
            <ul className="space-y-3">
              {replies.map((reply) => (
                <MessageItem
                  key={reply.id}
                  message={reply}
                  projectId={projectId}
                  discussionId={discussionId}
                  timeZone={timeZone}
                  canMutate={canMutateDiscussionMessage(role, userId, reply.authorId)}
                  onSave={(input) => patchReplyMutation.mutateAsync({ messageId: reply.id, ...input })}
                  onDelete={() => deleteReplyMutation.mutate(reply.id)}
                  attachmentApi={attachmentApi}
                  canEditAttachments={canReply && reply.authorId === userId}
                  canDeleteAttachments={
                    canReply && canMutateDiscussionMessage(role, userId, reply.authorId)
                  }
                  onDeleteAttachment={(attachment) =>
                    deleteAttachmentMutation.mutateAsync(attachment.id)
                  }
                  onReply={canReply ? () => setFocusToken((n) => n + 1) : undefined}
                  reactions={
                    <MessageReactions
                      message={reply}
                      cacheKey={threadKey}
                      accessToken={accessToken}
                      orgId={orgId}
                      projectId={projectId}
                      discussionId={discussionId}
                      canReact={canReply}
                    />
                  }
                />
              ))}
            </ul>
            </AttachmentUrlsProvider>
          ) : null}
          {canReply ? (
            <Composer
              className="relative mt-3"
              textareaClassName="input min-h-16 w-full"
              mentionMembers={mentionMembers}
              selfUserId={userId}
              placeholder={t("replyPlaceholder")}
              submitLabel={t("reply")}
              failedLabel={t("errors.replyFailed")}
              isPending={replyMutation.isPending}
              error={replyMutation.isError ? replyMutation.error : null}
              onSubmit={(input) => replyMutation.mutateAsync(input)}
              focusToken={focusToken}
              attachmentApi={attachmentApi}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
