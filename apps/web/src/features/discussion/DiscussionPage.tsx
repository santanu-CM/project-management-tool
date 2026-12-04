import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Lock, MoreHorizontal, Settings2 } from "lucide-react";
import { ApiError } from "../../lib/api";
import { useAuth } from "../auth/AuthContext";
import { useOrg } from "../shell/OrgContext";
import { useDismiss } from "../shell/useDismiss";
import { requestRealtimeTicket } from "../notifications/api";
import { listProjectMembers } from "../projects/projectMembersApi";
import {
  archiveDiscussion,
  createCategory,
  addParticipants,
  createDiscussion,
  createMessage,
  deleteCategory,
  deleteMessage,
  getDiscussion,
  listCategories,
  listDiscussions,
  listMessages,
  listParticipants,
  listSubscribers,
  removeParticipant,
  patchDiscussion,
  patchMessage,
  restoreDiscussion,
  subscribeMe,
  trashDiscussion,
  unarchiveDiscussion,
  unsubscribeMe,
  type DiscussionLifecycle,
  type DiscussionMessage,
  type DiscussionTopic,
} from "./api";
import { Composer, type ComposerSubmit } from "./Composer";
import { MessageItem, type MessageSave } from "./MessageItem";
import {
  AttachmentUrlsProvider,
  useAttachmentApi,
  useWindowFileDropGuard,
} from "./MessageAttachments";
import { MessageReactions } from "./MessageReactions";
import { membersVisibleForMentions } from "./mentionHelpers";
import { messagesKey, repliesKey, subscribersKey } from "./queryKeys";
import { ThreadPanel } from "./ThreadPanel";
import {
  canEditDiscussionTitle,
  canModerateDiscussionLifecycle,
  canMutateDiscussionMessage,
  canWriteDiscussions,
  isDiscussionWritable,
} from "./permissions";

const TOPIC_PAGE = 50;
const MESSAGE_PAGE = 50;

type CategoryFilter = "all" | "uncategorized" | string;

function topicsKey(
  orgId: string,
  projectId: string,
  lifecycle: DiscussionLifecycle,
  categoryFilter: CategoryFilter,
) {
  return ["discussions", orgId, projectId, lifecycle, categoryFilter] as const;
}

function categoriesKey(orgId: string, projectId: string) {
  return ["discussion-categories", orgId, projectId] as const;
}

function useDiscussionRealtime(input: {
  accessToken: string | null;
  orgId: string | null;
  projectId: string | null;
  discussionId: string | null;
  enabled: boolean;
}) {
  const queryClient = useQueryClient();
  const { accessToken, orgId, projectId, discussionId, enabled } = input;

  useEffect(() => {
    if (!enabled || !accessToken || !orgId || !projectId) {
      return;
    }
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const disconnect = () => {
      if (source) {
        source.close();
        source = null;
      }
    };

    const connect = async () => {
      if (closed) return;
      try {
        const { ticket } = await requestRealtimeTicket(accessToken, orgId);
        if (closed) return;
        disconnect();
        source = new EventSource(`/events?ticket=${encodeURIComponent(ticket)}`);
        source.onmessage = (event) => {
          let env: {
            name?: string;
            payload?: {
              orgId?: string;
              projectId?: string;
              discussionId?: string;
              parentMessageId?: string;
            };
          };
          try {
            env = JSON.parse(event.data) as typeof env;
          } catch {
            return;
          }
          if (env.name !== "discussion_message_added") return;
          if (env.payload?.orgId !== orgId || env.payload?.projectId !== projectId) return;
          void queryClient.invalidateQueries({ queryKey: ["discussions", orgId, projectId] });
          if (discussionId && env.payload.discussionId === discussionId) {
            void queryClient.invalidateQueries({
              queryKey: messagesKey(orgId, projectId, discussionId),
            });
            if (env.payload.parentMessageId) {
              void queryClient.invalidateQueries({
                queryKey: repliesKey(orgId, projectId, discussionId, env.payload.parentMessageId),
              });
            }
          }
        };
        source.onerror = () => {
          disconnect();
          if (closed) return;
          retryTimer = setTimeout(() => {
            void connect();
          }, 1500);
        };
      } catch {
        if (closed) return;
        retryTimer = setTimeout(() => {
          void connect();
        }, 3000);
      }
    };

    void connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      disconnect();
    };
  }, [accessToken, orgId, projectId, discussionId, enabled, queryClient]);
}

export function DiscussionPage() {
  const { t } = useTranslation("discussion");
  const { projectId: pathProjectId, discussionId } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { accessToken, user } = useAuth();
  const { orgId, current: org } = useOrg();
  const projectId = pathProjectId ?? null;
  const role = org?.role;
  const userId = user?.id ?? null;
  const timeZone = user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const canWrite = canWriteDiscussions(role);
  const canLifecycle = canModerateDiscussionLifecycle(role);

  const [lifecycle, setLifecycle] = useState<DiscussionLifecycle>("active");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newCategoryId, setNewCategoryId] = useState<string>("");
  const [newVisibility, setNewVisibility] = useState<"public" | "private">("public");
  const [newParticipantIds, setNewParticipantIds] = useState<string[]>([]);
  const [managingPeople, setManagingPeople] = useState(false);
  const [personToAdd, setPersonToAdd] = useState("");
  const [topicMenuOpen, setTopicMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameTitle, setRenameTitle] = useState("");
  const [managingCategories, setManagingCategories] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [subscribersOpen, setSubscribersOpen] = useState(false);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const subscribersPanelRef = useRef<HTMLDivElement | null>(null);
  const closeSubscribers = useCallback(() => setSubscribersOpen(false), []);
  useDismiss(subscribersOpen, closeSubscribers, subscribersPanelRef);

  useEffect(() => {
    setSubscribersOpen(false);
  }, [discussionId]);

  useDiscussionRealtime({
    accessToken,
    orgId,
    projectId,
    discussionId: discussionId ?? null,
    enabled: Boolean(accessToken && orgId && projectId),
  });

  const categoriesQuery = useQuery({
    queryKey: categoriesKey(orgId!, projectId!),
    enabled: Boolean(accessToken && orgId && projectId),
    queryFn: () => listCategories(accessToken!, orgId!, projectId!),
  });
  const categories = categoriesQuery.data?.categories ?? [];

  const membersQuery = useQuery({
    queryKey: ["project-members", orgId, projectId],
    enabled: Boolean(accessToken && orgId && projectId),
    queryFn: () => listProjectMembers(accessToken!, orgId!, projectId!),
  });
  const topicsQuery = useInfiniteQuery({
    queryKey: topicsKey(orgId!, projectId!, lifecycle, categoryFilter),
    enabled: Boolean(accessToken && orgId && projectId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      listDiscussions(accessToken!, orgId!, projectId!, {
        limit: TOPIC_PAGE,
        cursor: pageParam,
        lifecycle,
        categoryId: categoryFilter !== "all" && categoryFilter !== "uncategorized"
          ? categoryFilter
          : undefined,
        uncategorized: categoryFilter === "uncategorized",
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const topics = useMemo(
    () => topicsQuery.data?.pages.flatMap((page) => page.discussions) ?? [],
    [topicsQuery.data],
  );
  const topicsNext =
    topicsQuery.data?.pages[topicsQuery.data.pages.length - 1]?.nextCursor ?? null;

  const topicQuery = useQuery({
    queryKey: ["discussion", orgId, projectId, discussionId],
    enabled: Boolean(accessToken && orgId && projectId && discussionId),
    queryFn: () => getDiscussion(accessToken!, orgId!, projectId!, discussionId!),
  });
  const activeTopic = topicQuery.data ?? null;

  const participantsQuery = useQuery({
    queryKey: ["discussion-participants", orgId, projectId, discussionId],
    enabled: Boolean(
      accessToken && orgId && projectId && discussionId && activeTopic?.visibility === "private",
    ),
    queryFn: () => listParticipants(accessToken!, orgId!, projectId!, discussionId!),
  });
  const participantIds = useMemo(
    () => participantsQuery.data?.participants.map((row) => row.userId) ?? [],
    [participantsQuery.data],
  );

  const mentionMembers = useMemo(
    () =>
      membersVisibleForMentions(membersQuery.data ?? [], {
        visibility: activeTopic?.visibility ?? "public",
        participantUserIds: participantIds,
      }),
    [membersQuery.data, activeTopic?.visibility, participantIds],
  );
  const topicWritable = activeTopic ? isDiscussionWritable(activeTopic) : false;
  const canRename = activeTopic
    ? canEditDiscussionTitle(role, userId, activeTopic.createdByUserId)
    : false;

  const subscribersQuery = useQuery({
    queryKey: subscribersKey(orgId!, projectId!, discussionId ?? ""),
    enabled: Boolean(accessToken && orgId && projectId && discussionId),
    queryFn: () => listSubscribers(accessToken!, orgId!, projectId!, discussionId!),
  });
  const subscribed = subscribersQuery.data?.subscribed ?? false;
  const subscribers = subscribersQuery.data?.subscribers ?? [];
  const canSubscribe =
    canWrite && Boolean(activeTopic) && !activeTopic?.archivedAt && !activeTopic?.deletedAt;
  const canUnsubscribe =
    canWrite &&
    Boolean(activeTopic) &&
    (!activeTopic?.deletedAt || canLifecycle);

  const messagesQuery = useInfiniteQuery({
    queryKey: messagesKey(orgId!, projectId!, discussionId!),
    enabled: Boolean(accessToken && orgId && projectId && discussionId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      listMessages(accessToken!, orgId!, projectId!, discussionId!, {
        limit: MESSAGE_PAGE,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const messages: DiscussionMessage[] = useMemo(() => {
    const pages = messagesQuery.data?.pages ?? [];
    return [...pages].reverse().flatMap((page) => page.messages);
  }, [messagesQuery.data]);

  const messagesNext =
    messagesQuery.data?.pages[messagesQuery.data.pages.length - 1]?.nextCursor ?? null;

  // Only a new newest top-level message scrolls to the end: refetches, replies,
  // edits and "Load older" must not move the reader.
  const newestMessageId = messages[messages.length - 1]?.id ?? null;
  useEffect(() => {
    if (!discussionId || !newestMessageId) return;
    feedEndRef.current?.scrollIntoView({ block: "end" });
  }, [discussionId, newestMessageId]);

  const invalidateTopics = () => {
    void queryClient.invalidateQueries({ queryKey: ["discussions", orgId!, projectId!] });
    if (discussionId) {
      void queryClient.invalidateQueries({
        queryKey: ["discussion", orgId, projectId, discussionId],
      });
    }
  };

  const createTopicMutation = useMutation({
    mutationFn: (input: {
      title: string;
      categoryId?: string | null;
      visibility: "public" | "private";
      participantUserIds: string[];
    }) => createDiscussion(accessToken!, orgId!, projectId!, input),
    onSuccess: (topic) => {
      invalidateTopics();
      setCreating(false);
      setNewTitle("");
      setNewCategoryId("");
      setNewVisibility("public");
      setNewParticipantIds([]);
      setLifecycle("active");
      navigate(`/projects/${projectId}/discussion/${topic.id}`);
    },
  });

  const addPeopleMutation = useMutation({
    mutationFn: (userIds: string[]) =>
      addParticipants(accessToken!, orgId!, projectId!, discussionId!, userIds),
    onSuccess: () => {
      setPersonToAdd("");
      invalidateTopics();
      void queryClient.invalidateQueries({
        queryKey: ["discussion-participants", orgId, projectId, discussionId],
      });
    },
  });

  const removePersonMutation = useMutation({
    mutationFn: (userIdToRemove: string) =>
      removeParticipant(accessToken!, orgId!, projectId!, discussionId!, userIdToRemove),
    onSuccess: () => {
      invalidateTopics();
      void queryClient.invalidateQueries({
        queryKey: ["discussion-participants", orgId, projectId, discussionId],
      });
    },
  });

  const subscribeMutation = useMutation({
    mutationFn: () =>
      subscribed
        ? unsubscribeMe(accessToken!, orgId!, projectId!, discussionId!)
        : subscribeMe(accessToken!, orgId!, projectId!, discussionId!),
    onSuccess: () => {
      if (discussionId) {
        void queryClient.invalidateQueries({
          queryKey: subscribersKey(orgId!, projectId!, discussionId),
        });
      }
    },
  });

  const renameMutation = useMutation({
    mutationFn: (title: string) =>
      patchDiscussion(accessToken!, orgId!, projectId!, discussionId!, { title }),
    onSuccess: () => {
      setRenaming(false);
      setTopicMenuOpen(false);
      invalidateTopics();
    },
  });

  const categoryAssignMutation = useMutation({
    mutationFn: (categoryId: string | null) =>
      patchDiscussion(accessToken!, orgId!, projectId!, discussionId!, { categoryId }),
    onSuccess: () => {
      invalidateTopics();
    },
  });

  const archiveMutation = useMutation({
    mutationFn: () => archiveDiscussion(accessToken!, orgId!, projectId!, discussionId!),
    onSuccess: () => {
      setTopicMenuOpen(false);
      setLifecycle("archived");
      invalidateTopics();
    },
  });

  const unarchiveMutation = useMutation({
    mutationFn: () => unarchiveDiscussion(accessToken!, orgId!, projectId!, discussionId!),
    onSuccess: () => {
      setTopicMenuOpen(false);
      setLifecycle("active");
      invalidateTopics();
    },
  });

  const trashMutation = useMutation({
    mutationFn: () => trashDiscussion(accessToken!, orgId!, projectId!, discussionId!),
    onSuccess: () => {
      setTopicMenuOpen(false);
      setLifecycle("trashed");
      invalidateTopics();
    },
  });

  const restoreMutation = useMutation({
    mutationFn: () => restoreDiscussion(accessToken!, orgId!, projectId!, discussionId!),
    onSuccess: () => {
      setTopicMenuOpen(false);
      setLifecycle("active");
      invalidateTopics();
    },
  });

  const createCategoryMutation = useMutation({
    mutationFn: (name: string) =>
      createCategory(accessToken!, orgId!, projectId!, { name }),
    onSuccess: () => {
      setCategoryName("");
      void queryClient.invalidateQueries({ queryKey: categoriesKey(orgId!, projectId!) });
    },
  });

  const deleteCategoryMutation = useMutation({
    mutationFn: (categoryId: string) =>
      deleteCategory(accessToken!, orgId!, projectId!, categoryId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: categoriesKey(orgId!, projectId!) });
      invalidateTopics();
      if (categoryFilter !== "all" && categoryFilter !== "uncategorized") {
        setCategoryFilter("all");
      }
    },
  });

  const postMutation = useMutation({
    mutationFn: (input: ComposerSubmit) =>
      createMessage(accessToken!, orgId!, projectId!, discussionId!, {
        body: input.body,
        mentionUserIds: input.mentionUserIds,
        attachmentIds: input.attachmentIds.length > 0 ? input.attachmentIds : undefined,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: messagesKey(orgId!, projectId!, discussionId!),
      });
      void queryClient.invalidateQueries({
        queryKey: subscribersKey(orgId!, projectId!, discussionId!),
      });
      invalidateTopics();
    },
  });

  const patchMutation = useMutation({
    mutationFn: ({ messageId, ...input }: MessageSave & { messageId: string }) =>
      patchMessage(accessToken!, orgId!, projectId!, discussionId!, messageId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: messagesKey(orgId!, projectId!, discussionId!),
      });
    },
  });

  const attachmentApi = useAttachmentApi(
    accessToken ?? "",
    orgId ?? "",
    projectId ?? "",
    discussionId ?? "",
  );
  useWindowFileDropGuard();

  const deleteAttachmentMutation = useMutation({
    mutationFn: (attachmentId: string) => attachmentApi.remove(attachmentId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: messagesKey(orgId!, projectId!, discussionId!),
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (messageId: string) =>
      deleteMessage(accessToken!, orgId!, projectId!, discussionId!, messageId),
    onSuccess: (_result, messageId) => {
      queryClient.removeQueries({
        queryKey: repliesKey(orgId!, projectId!, discussionId!, messageId),
      });
      void queryClient.invalidateQueries({
        queryKey: messagesKey(orgId!, projectId!, discussionId!),
      });
      invalidateTopics();
    },
  });

  const deleteTopLevel = (message: DiscussionMessage) => {
    const replyCount = message.replyCount ?? 0;
    if (replyCount > 0 && !window.confirm(t("confirmDeleteThread", { count: replyCount }))) {
      return;
    }
    deleteMutation.mutate(message.id);
  };

  if (!orgId || !projectId || !accessToken) {
    return null;
  }

  const emptyLabel =
    lifecycle === "archived"
      ? t("emptyArchived")
      : lifecycle === "trashed"
        ? t("emptyTrash")
        : t("emptyTopics");

  return (
    <div className="flex h-[calc(100vh-8rem)] min-h-[28rem] gap-0 border-t border-neutral-200">
      <aside className="flex w-80 shrink-0 flex-col border-r border-neutral-200 bg-white">
        <div className="flex items-center justify-between gap-2 border-b border-neutral-200 px-4 py-3">
          <h1 className="text-subtitle font-semibold text-neutral-900">{t("title")}</h1>
          <div className="flex items-center gap-1">
            {canLifecycle ? (
              <button
                type="button"
                className="rounded p-1.5 text-neutral-500 hover:bg-neutral-100"
                title={t("category.manage")}
                aria-label={t("category.manage")}
                onClick={() => setManagingCategories(true)}
              >
                <Settings2 className="h-4 w-4" />
              </button>
            ) : null}
            {canWrite && lifecycle === "active" ? (
              <button
                type="button"
                className="btn-primary px-2.5 py-1 text-caption"
                onClick={() => setCreating(true)}
              >
                {t("newTopic")}
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex gap-1 border-b border-neutral-200 px-3 py-2">
          {(["active", "archived"] as const).map((key) => (
            <button
              key={key}
              type="button"
              className={`rounded px-2.5 py-1 text-caption ${
                lifecycle === key
                  ? "bg-brand-50 font-medium text-brand-700"
                  : "text-neutral-600 hover:bg-neutral-50"
              }`}
              onClick={() => {
                setLifecycle(key);
                navigate(`/projects/${projectId}/discussion`);
              }}
            >
              {t(`lifecycle.${key}`)}
            </button>
          ))}
          {canLifecycle ? (
            <button
              type="button"
              className={`rounded px-2.5 py-1 text-caption ${
                lifecycle === "trashed"
                  ? "bg-brand-50 font-medium text-brand-700"
                  : "text-neutral-600 hover:bg-neutral-50"
              }`}
              onClick={() => {
                setLifecycle("trashed");
                navigate(`/projects/${projectId}/discussion`);
              }}
            >
              {t("lifecycle.trashed")}
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap gap-1 border-b border-neutral-200 px-3 py-2">
          <button
            type="button"
            className={`rounded-full px-2 py-0.5 text-caption ${
              categoryFilter === "all"
                ? "bg-neutral-900 text-white"
                : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200"
            }`}
            onClick={() => setCategoryFilter("all")}
          >
            {t("category.all")}
          </button>
          <button
            type="button"
            className={`rounded-full px-2 py-0.5 text-caption ${
              categoryFilter === "uncategorized"
                ? "bg-neutral-900 text-white"
                : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200"
            }`}
            onClick={() => setCategoryFilter("uncategorized")}
          >
            {t("category.uncategorized")}
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className={`rounded-full px-2 py-0.5 text-caption ${
                categoryFilter === cat.id
                  ? "bg-neutral-900 text-white"
                  : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200"
              }`}
              onClick={() => setCategoryFilter(cat.id)}
            >
              <span
                className="mr-1 inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: cat.color }}
              />
              {cat.name}
            </button>
          ))}
        </div>

        {creating ? (
          <form
            className="space-y-2 border-b border-neutral-200 px-4 py-3"
            onSubmit={(event) => {
              event.preventDefault();
              const title = newTitle.trim();
              if (!title || createTopicMutation.isPending) return;
              createTopicMutation.mutate({
                title,
                categoryId: newCategoryId || null,
                visibility: newVisibility,
                participantUserIds: newVisibility === "private" ? newParticipantIds : [],
              });
            }}
          >
            <input
              className="input w-full"
              value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
              placeholder={t("topicTitlePlaceholder")}
              maxLength={200}
              autoFocus
            />
            {categories.length > 0 ? (
              <select
                className="input w-full"
                value={newCategoryId}
                onChange={(event) => setNewCategoryId(event.target.value)}
              >
                <option value="">{t("category.none")}</option>
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            ) : null}
            <fieldset className="space-y-1">
              <legend className="text-caption text-neutral-600">{t("visibility.label")}</legend>
              <label className="flex items-center gap-2 text-caption text-neutral-800">
                <input
                  type="radio"
                  name="discussion-visibility"
                  checked={newVisibility === "public"}
                  onChange={() => {
                    setNewVisibility("public");
                    setNewParticipantIds([]);
                  }}
                />
                {t("visibility.public")}
              </label>
              <label className="flex items-center gap-2 text-caption text-neutral-800">
                <input
                  type="radio"
                  name="discussion-visibility"
                  checked={newVisibility === "private"}
                  onChange={() => setNewVisibility("private")}
                />
                {t("visibility.private")}
              </label>
              <p className="text-caption text-neutral-500">
                {newVisibility === "private" ? t("visibility.privateHint") : t("visibility.publicHint")}
              </p>
            </fieldset>
            {newVisibility === "private" ? (
              <ul className="max-h-36 space-y-1 overflow-y-auto rounded border border-neutral-200 p-2">
                {(membersQuery.data ?? [])
                  .filter((member) => member.userId !== userId)
                  .map((member) => {
                    const checked = newParticipantIds.includes(member.userId);
                    const atCap = newParticipantIds.length >= 49 && !checked;
                    return (
                      <li key={member.userId}>
                        <label className="flex items-center gap-2 text-caption text-neutral-800">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={atCap}
                            onChange={() => {
                              setNewParticipantIds((current) =>
                                checked
                                  ? current.filter((id) => id !== member.userId)
                                  : [...current, member.userId],
                              );
                            }}
                          />
                          {member.name}
                        </label>
                      </li>
                    );
                  })}
              </ul>
            ) : null}
            <div className="flex gap-2">
              <button
                type="submit"
                className="btn-primary px-2.5 py-1 text-caption"
                disabled={!newTitle.trim() || createTopicMutation.isPending}
              >
                {t("createTopic")}
              </button>
              <button
                type="button"
                className="btn-secondary px-2.5 py-1 text-caption"
                onClick={() => {
                  setCreating(false);
                  setNewTitle("");
                  setNewCategoryId("");
                  setNewVisibility("public");
                  setNewParticipantIds([]);
                }}
              >
                {t("cancel")}
              </button>
            </div>
            {createTopicMutation.isError ? (
              <p className="text-caption text-danger-600">{t("errors.createFailed")}</p>
            ) : null}
          </form>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {topicsQuery.isLoading ? (
            <p className="px-4 py-6 text-body text-neutral-600">{t("loading")}</p>
          ) : topicsQuery.isError ? (
            <p className="px-4 py-6 text-body text-danger-600">{t("errors.loadFailed")}</p>
          ) : topics.length === 0 ? (
            <p className="px-4 py-6 text-body text-neutral-600">{emptyLabel}</p>
          ) : (
            <ul className="divide-y divide-neutral-100">
              {topics.map((topic: DiscussionTopic) => {
                const active = topic.id === discussionId;
                return (
                  <li key={topic.id}>
                    <Link
                      to={`/projects/${projectId}/discussion/${topic.id}`}
                      className={`block px-4 py-3 hover:bg-neutral-50 ${
                        active ? "bg-brand-50" : ""
                      }`}
                    >
                      <div className="flex items-center gap-2 text-body font-medium text-neutral-900">
                        {topic.visibility === "private" ? (
                          <Lock className="h-3.5 w-3.5 shrink-0 text-neutral-500" aria-hidden="true" />
                        ) : null}
                        <span>{topic.title}</span>
                      </div>
                      <div className="mt-0.5 text-caption text-neutral-600">
                        {topic.category ? (
                          <span className="mr-1 inline-flex items-center gap-1">
                            <span
                              className="inline-block h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: topic.category.color }}
                            />
                            {topic.category.name}
                            <span>·</span>
                          </span>
                        ) : null}
                        {topic.visibility === "private" ? (
                          <>
                            <span className="mr-1">{t("visibility.badge")}</span>
                            <span>·</span>{" "}
                            {t("visibility.people", { count: topic.participantCount })}
                            <span> · </span>
                          </>
                        ) : null}
                        {t("messageCount", { count: topic.messageCount })}
                        {topic.createdBy ? ` · ${topic.createdBy.name}` : null}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {topicsNext ? (
            <div className="p-3">
              <button
                type="button"
                className="btn-secondary w-full px-2 py-1.5 text-caption"
                disabled={topicsQuery.isFetchingNextPage}
                onClick={() => void topicsQuery.fetchNextPage()}
              >
                {topicsQuery.isFetchingNextPage ? t("loadingMore") : t("loadMoreTopics")}
              </button>
            </div>
          ) : null}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col bg-white">
        {!discussionId ? (
          <div className="flex flex-1 items-center justify-center px-6 text-body text-neutral-600">
            {t("selectTopic")}
          </div>
        ) : topicQuery.isError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-body text-neutral-800">{t("topicUnavailable")}</p>
            <p className="text-caption text-neutral-600">{t("topicUnavailableHint")}</p>
            <Link
              to={`/projects/${projectId}/discussion`}
              className="mt-2 text-caption text-brand-600 hover:underline"
            >
              {t("backToList")}
            </Link>
          </div>
        ) : (
          <>
            <header className="border-b border-neutral-200 px-6 py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  {renaming ? (
                    <form
                      className="flex flex-wrap items-center gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const title = renameTitle.trim();
                        if (!title || renameMutation.isPending) return;
                        renameMutation.mutate(title);
                      }}
                    >
                      <input
                        className="input max-w-md flex-1"
                        value={renameTitle}
                        onChange={(event) => setRenameTitle(event.target.value)}
                        maxLength={200}
                        autoFocus
                      />
                      <button type="submit" className="btn-primary px-2.5 py-1 text-caption">
                        {t("save")}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary px-2.5 py-1 text-caption"
                        onClick={() => setRenaming(false)}
                      >
                        {t("cancel")}
                      </button>
                    </form>
                  ) : (
                    <h2 className="flex items-center gap-2 text-heading font-semibold text-neutral-900">
                      {activeTopic?.visibility === "private" ? (
                        <span className="inline-flex items-center gap-1 rounded bg-neutral-100 px-1.5 py-0.5 text-caption font-medium text-neutral-700">
                          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                          {t("visibility.badge")}
                          <span className="text-neutral-500">
                            {t("visibility.people", { count: activeTopic.participantCount })}
                          </span>
                        </span>
                      ) : null}
                      {activeTopic?.title ?? "…"}
                    </h2>
                  )}
                  {activeTopic?.visibility === "private" &&
                  canEditDiscussionTitle(role, userId, activeTopic.createdByUserId) ? (
                    <div className="mt-2">
                      <button
                        type="button"
                        className="text-caption text-brand-600 hover:underline"
                        onClick={() => setManagingPeople((open) => !open)}
                      >
                        {t("visibility.manage")}
                      </button>
                      {managingPeople ? (
                        <div className="mt-2 max-w-sm space-y-2 rounded border border-neutral-200 p-2">
                          <ul className="space-y-1">
                            {(participantsQuery.data?.participants ?? []).map((person) => (
                              <li
                                key={person.userId}
                                className="flex items-center justify-between gap-2 text-caption"
                              >
                                <span>
                                  {person.user.name}
                                  {person.userId === activeTopic.createdByUserId
                                    ? ` · ${t("visibility.creator")}`
                                    : ""}
                                </span>
                                {person.userId !== activeTopic.createdByUserId ? (
                                  <button
                                    type="button"
                                    className="text-danger-600 hover:underline"
                                    disabled={removePersonMutation.isPending}
                                    onClick={() => removePersonMutation.mutate(person.userId)}
                                  >
                                    {t("visibility.remove")}
                                  </button>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                          <div className="flex gap-2">
                            <select
                              className="input min-w-0 flex-1 py-1 text-caption"
                              value={personToAdd}
                              onChange={(event) => setPersonToAdd(event.target.value)}
                            >
                              <option value="">{t("visibility.add")}</option>
                              {(membersQuery.data ?? [])
                                .filter((member) => !participantIds.includes(member.userId))
                                .map((member) => (
                                  <option key={member.userId} value={member.userId}>
                                    {member.name}
                                  </option>
                                ))}
                            </select>
                            <button
                              type="button"
                              className="btn-secondary px-2 py-1 text-caption"
                              disabled={!personToAdd || addPeopleMutation.isPending}
                              onClick={() => addPeopleMutation.mutate([personToAdd])}
                            >
                              {t("visibility.add")}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {activeTopic?.createdBy ? (
                    <p className="mt-1 text-caption text-neutral-600">
                      {t("startedBy", { name: activeTopic.createdBy.name })}
                    </p>
                  ) : null}
                  {canWrite && activeTopic && !activeTopic.deletedAt ? (
                    <label className="mt-2 flex items-center gap-2 text-caption text-neutral-600">
                      <span>{t("category.label")}</span>
                      <select
                        className="input py-1 text-caption"
                        value={activeTopic.categoryId ?? ""}
                        disabled={categoryAssignMutation.isPending}
                        onChange={(event) => {
                          const value = event.target.value;
                          categoryAssignMutation.mutate(value || null);
                        }}
                      >
                        <option value="">{t("category.none")}</option>
                        {categories.map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {cat.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-start gap-2">
                  {discussionId && activeTopic ? (
                    <div className="relative" ref={subscribersPanelRef}>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {subscribed && canUnsubscribe ? (
                          <button
                            type="button"
                            className="btn-secondary px-2.5 py-1 text-caption"
                            disabled={subscribeMutation.isPending}
                            aria-pressed={true}
                            aria-label={t("subscribeAria.unsubscribe")}
                            title={t("subscribeAria.unsubscribe")}
                            onClick={() => subscribeMutation.mutate()}
                          >
                            {t("subscribed")}
                          </button>
                        ) : canSubscribe ? (
                          <button
                            type="button"
                            className="btn-primary px-2.5 py-1 text-caption"
                            disabled={subscribeMutation.isPending}
                            aria-pressed={false}
                            aria-label={t("subscribeAria.subscribe")}
                            onClick={() => subscribeMutation.mutate()}
                          >
                            {t("subscribe")}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="text-caption text-neutral-600 hover:text-neutral-900"
                          aria-expanded={subscribersOpen}
                          aria-haspopup="dialog"
                          aria-controls="discussion-subscribers-panel"
                          onClick={() => setSubscribersOpen((open) => !open)}
                        >
                          {t("subscriberCount", { count: subscribers.length })}
                        </button>
                      </div>
                      {subscribersOpen ? (
                        <div
                          id="discussion-subscribers-panel"
                          role="dialog"
                          aria-label={t("subscribersTitle")}
                          className="absolute right-0 z-20 mt-1 max-h-56 w-56 overflow-hidden rounded border border-neutral-200 bg-white py-2 shadow-sm sm:w-64"
                        >
                          <p className="px-3 pb-1 text-caption font-medium text-neutral-900">
                            {t("subscribersTitle")}
                          </p>
                          {subscribersQuery.isLoading ? (
                            <p className="px-3 py-2 text-caption text-neutral-500">{t("loading")}</p>
                          ) : subscribersQuery.isError ? (
                            <p className="px-3 py-2 text-caption text-danger-600">
                              {t("errors.subscribersLoadFailed")}
                            </p>
                          ) : subscribers.length === 0 ? (
                            <p className="px-3 py-2 text-caption text-neutral-500">
                              {t("subscribersEmpty")}
                            </p>
                          ) : (
                            <ul className="max-h-44 overflow-y-auto">
                              {subscribers.map((row) => (
                                <li
                                  key={row.id}
                                  className="truncate px-3 py-1.5 text-caption text-neutral-800"
                                >
                                  {row.user.name}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ) : null}
                      {subscribeMutation.isError ? (
                        <p className="mt-1 text-caption text-danger-600">
                          {subscribeMutation.error instanceof ApiError &&
                          subscribeMutation.error.code === "DISCUSSION_ARCHIVED"
                            ? t("errors.subscribeArchived")
                            : subscribeMutation.error instanceof ApiError &&
                                subscribeMutation.error.code === "DISCUSSION_TRASHED"
                              ? t("errors.subscribeTrashed")
                              : t("errors.subscribeFailed")}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                {(canRename || canLifecycle) && activeTopic ? (
                  <div className="relative">
                    <button
                      type="button"
                      className="rounded p-1.5 text-neutral-500 hover:bg-neutral-100"
                      aria-label="Topic actions"
                      onClick={() => setTopicMenuOpen((open) => !open)}
                    >
                      <MoreHorizontal className="h-5 w-5" />
                    </button>
                    {topicMenuOpen ? (
                      <div className="absolute right-0 z-10 mt-1 w-40 rounded border border-neutral-200 bg-white py-1 shadow-sm">
                        {canRename && !activeTopic.deletedAt ? (
                          <button
                            type="button"
                            className="block w-full px-3 py-1.5 text-left text-caption hover:bg-neutral-50"
                            onClick={() => {
                              setRenameTitle(activeTopic.title);
                              setRenaming(true);
                              setTopicMenuOpen(false);
                            }}
                          >
                            {t("rename")}
                          </button>
                        ) : null}
                        {canLifecycle && !activeTopic.deletedAt && !activeTopic.archivedAt ? (
                          <button
                            type="button"
                            className="block w-full px-3 py-1.5 text-left text-caption hover:bg-neutral-50"
                            onClick={() => archiveMutation.mutate()}
                          >
                            {t("archive")}
                          </button>
                        ) : null}
                        {canLifecycle && activeTopic.archivedAt && !activeTopic.deletedAt ? (
                          <button
                            type="button"
                            className="block w-full px-3 py-1.5 text-left text-caption hover:bg-neutral-50"
                            onClick={() => unarchiveMutation.mutate()}
                          >
                            {t("unarchive")}
                          </button>
                        ) : null}
                        {canLifecycle && !activeTopic.deletedAt ? (
                          <button
                            type="button"
                            className="block w-full px-3 py-1.5 text-left text-caption text-danger-600 hover:bg-neutral-50"
                            onClick={() => {
                              if (window.confirm(t("confirmTrash"))) {
                                trashMutation.mutate();
                              } else {
                                setTopicMenuOpen(false);
                              }
                            }}
                          >
                            {t("moveToTrash")}
                          </button>
                        ) : null}
                        {canLifecycle && activeTopic.deletedAt ? (
                          <button
                            type="button"
                            className="block w-full px-3 py-1.5 text-left text-caption hover:bg-neutral-50"
                            onClick={() => restoreMutation.mutate()}
                          >
                            {t("restore")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                </div>
              </div>
              {activeTopic?.archivedAt && !activeTopic.deletedAt ? (
                <p className="mt-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-caption text-amber-900">
                  {t("banner.archived")}
                </p>
              ) : null}
              {activeTopic?.deletedAt ? (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-neutral-200 bg-neutral-50 px-3 py-2 text-caption text-neutral-800">
                  <span>{t("banner.trashed")}</span>
                  {canLifecycle ? (
                    <button
                      type="button"
                      className="btn-secondary px-2.5 py-1 text-caption"
                      onClick={() => restoreMutation.mutate()}
                    >
                      {t("restore")}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {renameMutation.isError ||
              archiveMutation.isError ||
              unarchiveMutation.isError ||
              trashMutation.isError ||
              restoreMutation.isError ? (
                <p className="mt-2 text-caption text-danger-600">{t("errors.lifecycleFailed")}</p>
              ) : null}
              {renameMutation.isError ? (
                <p className="mt-2 text-caption text-danger-600">{t("errors.renameFailed")}</p>
              ) : null}
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
              {messagesNext ? (
                <div className="mb-4 flex justify-center">
                  <button
                    type="button"
                    className="btn-secondary px-3 py-1.5 text-caption"
                    disabled={messagesQuery.isFetchingNextPage}
                    onClick={() => void messagesQuery.fetchNextPage()}
                  >
                    {messagesQuery.isFetchingNextPage ? t("loadingMore") : t("loadOlder")}
                  </button>
                </div>
              ) : null}

              {messagesQuery.isLoading ? (
                <p className="text-body text-neutral-600">{t("loading")}</p>
              ) : messagesQuery.isError ? (
                <p className="text-body text-danger-600">{t("errors.loadFailed")}</p>
              ) : messages.length === 0 ? (
                <p className="text-body text-neutral-600">{t("emptyMessages")}</p>
              ) : (
                <AttachmentUrlsProvider
                  accessToken={accessToken}
                  orgId={orgId}
                  projectId={projectId}
                  discussionId={discussionId!}
                  messages={messages}
                >
                <ul className="space-y-4">
                  {messages.map((message) => (
                    <MessageItem
                      key={message.id}
                      message={message}
                      projectId={projectId}
                      discussionId={discussionId!}
                      timeZone={timeZone}
                      canMutate={canMutateDiscussionMessage(role, userId, message.authorId)}
                      onSave={(input) => patchMutation.mutateAsync({ messageId: message.id, ...input })}
                      onDelete={() => deleteTopLevel(message)}
                      attachmentApi={attachmentApi}
                      canEditAttachments={
                        canWrite && topicWritable && message.authorId === userId
                      }
                      canDeleteAttachments={
                        canWrite &&
                        topicWritable &&
                        canMutateDiscussionMessage(role, userId, message.authorId)
                      }
                      onDeleteAttachment={(attachment) =>
                        deleteAttachmentMutation.mutateAsync(attachment.id)
                      }
                      reactions={
                        <MessageReactions
                          message={message}
                          cacheKey={messagesKey(orgId, projectId, message.discussionId)}
                          accessToken={accessToken}
                          orgId={orgId}
                          projectId={projectId}
                          discussionId={message.discussionId}
                          canReact={canWrite && topicWritable}
                        />
                      }
                    >
                      <ThreadPanel
                        root={message}
                        accessToken={accessToken}
                        orgId={orgId}
                        projectId={projectId}
                        discussionId={message.discussionId}
                        role={role}
                        userId={userId}
                        timeZone={timeZone}
                        canReply={canWrite && topicWritable}
                        mentionMembers={mentionMembers}
                      />
                    </MessageItem>
                  ))}
                </ul>
                </AttachmentUrlsProvider>
              )}
              <div ref={feedEndRef} />
            </div>

            {canWrite && topicWritable ? (
              <Composer
                key={discussionId}
                className="relative shrink-0 border-t border-neutral-200 px-6 py-3"
                mentionMembers={mentionMembers}
                selfUserId={userId}
                placeholder={t("composerPlaceholder")}
                submitLabel={t("post")}
                failedLabel={t("errors.postFailed")}
                isPending={postMutation.isPending}
                error={postMutation.isError ? postMutation.error : null}
                onSubmit={(input) => postMutation.mutateAsync(input)}
                attachmentApi={attachmentApi}
              />
            ) : null}
          </>
        )}
      </section>

      {managingCategories ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4">
          <div className="w-full max-w-md rounded-lg border border-neutral-200 bg-white p-5 shadow-lg">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-subtitle font-semibold text-neutral-900">
                {t("category.manage")}
              </h3>
              <button
                type="button"
                className="btn-secondary px-2.5 py-1 text-caption"
                onClick={() => setManagingCategories(false)}
              >
                {t("cancel")}
              </button>
            </div>
            <form
              className="mt-4 flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const name = categoryName.trim();
                if (!name || createCategoryMutation.isPending) return;
                createCategoryMutation.mutate(name);
              }}
            >
              <input
                className="input flex-1"
                value={categoryName}
                onChange={(event) => setCategoryName(event.target.value)}
                placeholder={t("category.namePlaceholder")}
                maxLength={100}
              />
              <button
                type="submit"
                className="btn-primary px-2.5 py-1 text-caption"
                disabled={!categoryName.trim() || createCategoryMutation.isPending}
              >
                {t("category.create")}
              </button>
            </form>
            {createCategoryMutation.isError || deleteCategoryMutation.isError ? (
              <p className="mt-2 text-caption text-danger-600">{t("errors.categoryFailed")}</p>
            ) : null}
            <ul className="mt-4 max-h-64 space-y-2 overflow-y-auto">
              {categories.map((cat) => (
                <li
                  key={cat.id}
                  className="flex items-center justify-between gap-2 rounded border border-neutral-100 px-3 py-2"
                >
                  <span className="flex items-center gap-2 text-body text-neutral-800">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: cat.color }}
                    />
                    {cat.name}
                  </span>
                  <button
                    type="button"
                    className="text-caption text-danger-600 hover:underline"
                    onClick={() => {
                      if (window.confirm(t("confirmDeleteCategory"))) {
                        deleteCategoryMutation.mutate(cat.id);
                      }
                    }}
                  >
                    {t("delete")}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}
