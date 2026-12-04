import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError } from "../../lib/api";
import {
  createLabel,
  deleteLabel,
  createTask,
  type BoardData,
  type BoardLabel,
  type BoardTask,
  type OrgMember,
  type TaskListContainer,
  type TaskPriority,
} from "../board/api";
import { boardQueryPrefix } from "../board/useBoard";
import { ganttQueryKey } from "../gantt/useGantt";
import { listProjectTasks, tableTasksQueryPrefix } from "../table/api";
import { mergeMovedTask } from "../board/order";
import { useDismiss } from "../shell/useDismiss";
import {
  completeUpload,
  createComment,
  createManualEntry,
  deleteAttachment,
  deleteComment,
  downloadAttachment,
  getOrgTimer,
  getTask,
  initiateUpload,
  listAttachments,
  listComments,
  listTaskHistory,
  listTimeEntries,
  patchComment,
  patchTask,
  putPresignedFile,
  startTimer,
  stopTimer,
  type TaskAttachment,
} from "./api";
import { AttachmentsSection } from "./AttachmentsSection";
import { CommentsSection } from "./CommentsSection";
import { HistorySection } from "./HistorySection";
import { MAX_ATTACHMENT_BYTES, declaredContentType, formatDuration } from "./files";
import {
  canCreateLabels,
  canMutateTask,
  canWriteAttachments,
  canWriteComments,
  canWriteTime,
} from "./permissions";
import { SubtaskList } from "./SubtaskList";
import { TaskFields } from "./TaskFields";
import { TimeSection, totalLoggedSeconds, useElapsedSeconds } from "./TimeSection";

const FOCUS_HIGHLIGHT_MS = 2000;

function parseFocusTab(value: string | null): "comments" | "history" | null {
  if (value === "comments" || value === "history") {
    return value;
  }
  return null;
}

function commentsKey(orgId: string, projectId: string, taskId: string) {
  return ["comments", orgId, projectId, taskId] as const;
}
function historyKey(orgId: string, projectId: string, taskId: string) {
  return ["task-history", orgId, projectId, taskId] as const;
}
function attachmentsKey(orgId: string, projectId: string, taskId: string) {
  return ["attachments", orgId, projectId, taskId] as const;
}
function timeEntriesKey(orgId: string, projectId: string, taskId: string) {
  return ["time-entries", orgId, projectId, taskId] as const;
}
function timerKey(orgId: string) {
  return ["org-timer", orgId] as const;
}

function findTaskOnBoard(board: BoardData | undefined, taskId: string): BoardTask | undefined {
  if (!board) {
    return undefined;
  }
  for (const list of board.lists) {
    const task = list.tasks.find((row) => row.id === taskId);
    if (task) {
      return task;
    }
  }
  return undefined;
}

export function TaskDetailPanel({
  accessToken,
  orgId,
  projectId,
  taskId,
  role,
  userId,
  timeZone,
  members,
  board,
  taskLists = [],
  stackParentTitle,
  onClose,
  onOpenSubtask,
  onBackToParent,
}: {
  accessToken: string;
  orgId: string;
  projectId: string;
  taskId: string;
  role: string | undefined;
  userId: string;
  timeZone: string;
  members: OrgMember[];
  board: BoardData | undefined;
  taskLists?: TaskListContainer[];
  stackParentTitle?: string;
  onClose: () => void;
  onOpenSubtask: (taskId: string) => void;
  onBackToParent: () => void;
}) {
  const { t } = useTranslation("task");
  const { t: tc } = useTranslation("common");
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const focusTabParam = parseFocusTab(searchParams.get("focusTab"));
  const focusIdParam = searchParams.get("focusId");
  const [activityTab, setActivityTab] = useState<"comments" | "history">(
    () => focusTabParam ?? "comments",
  );
  const focusAppliedRef = useRef<string | null>(null);
  const queryClient = useQueryClient();

  const cached = findTaskOnBoard(board, taskId);
  const taskQuery = useQuery({
    queryKey: ["task", orgId, projectId, taskId],
    queryFn: () => getTask(accessToken, orgId, projectId, taskId),
    enabled: Boolean(accessToken && orgId && projectId && taskId),
  });
  const task = taskQuery.data ?? cached;

  useDismiss(true, onClose, panelRef);

  useEffect(() => {
    setActivityTab(focusTabParam ?? "comments");
    focusAppliedRef.current = null;
  }, [taskId]);

  useEffect(() => {
    if (!focusTabParam) {
      return;
    }
    setActivityTab(focusTabParam);
    focusAppliedRef.current = null;
  }, [focusTabParam, focusIdParam]);

  const commentsQuery = useQuery({
    queryKey: commentsKey(orgId, projectId, taskId),
    queryFn: () => listComments(accessToken, orgId, projectId, taskId),
    enabled: Boolean(task),
  });
  const historyQuery = useQuery({
    queryKey: historyKey(orgId, projectId, taskId),
    queryFn: () => listTaskHistory(accessToken, orgId, projectId, taskId),
    enabled: Boolean(task && (activityTab === "history" || focusTabParam === "history")),
  });

  const clearFocusParams = useCallback(() => {
    setSearchParams(
      (current) => {
        if (!current.has("focusTab") && !current.has("focusId")) {
          return current;
        }
        const next = new URLSearchParams(current);
        next.delete("focusTab");
        next.delete("focusId");
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);

  useEffect(() => {
    if (!focusIdParam || !task) {
      return;
    }
    const applyKey = `${taskId}:${focusTabParam ?? activityTab}:${focusIdParam}`;
    if (focusAppliedRef.current === applyKey) {
      return;
    }

    const tryScroll = (id: string) => {
      const node = panelRef.current?.querySelector(
        `[data-focus-id="${CSS.escape(id)}"]`,
      ) as HTMLElement | null;
      if (!node) {
        return false;
      }
      node.scrollIntoView({ block: "nearest", behavior: "smooth" });
      node.classList.add("ring-2", "ring-brand-500", "bg-brand-50");
      window.setTimeout(() => {
        node.classList.remove("ring-2", "ring-brand-500", "bg-brand-50");
      }, FOCUS_HIGHLIGHT_MS);
      focusAppliedRef.current = applyKey;
      clearFocusParams();
      return true;
    };

    if (activityTab === "comments") {
      if (commentsQuery.isLoading || commentsQuery.isFetching) {
        return;
      }
      const comments = commentsQuery.data ?? [];
      const found = comments.some((row) => row.id === focusIdParam);
      if (found) {
        // Wait a frame so the comment list is painted.
        requestAnimationFrame(() => {
          if (!tryScroll(focusIdParam)) {
            clearFocusParams();
          }
        });
        return;
      }
      // Comment gone - fall back to history row matching metadata.commentId or audit id.
      setActivityTab("history");
      return;
    }

    if (activityTab === "history") {
      if (historyQuery.isLoading || historyQuery.isFetching) {
        return;
      }
      const history = historyQuery.data ?? [];
      const match =
        history.find((row) => row.id === focusIdParam) ??
        history.find((row) => {
          const meta = row.metadata;
          return (
            meta &&
            typeof meta === "object" &&
            !Array.isArray(meta) &&
            (meta as { commentId?: unknown }).commentId === focusIdParam
          );
        });
      if (match) {
        requestAnimationFrame(() => {
          if (!tryScroll(match.id)) {
            clearFocusParams();
          }
        });
        return;
      }
      clearFocusParams();
    }
  }, [
    activityTab,
    clearFocusParams,
    commentsQuery.data,
    commentsQuery.isFetching,
    commentsQuery.isLoading,
    focusIdParam,
    focusTabParam,
    historyQuery.data,
    historyQuery.isFetching,
    historyQuery.isLoading,
    task,
    taskId,
  ]);

  const attachmentsQuery = useQuery({
    queryKey: attachmentsKey(orgId, projectId, taskId),
    queryFn: () => listAttachments(accessToken, orgId, projectId, taskId),
    enabled: Boolean(task),
  });
  const timeQuery = useQuery({
    queryKey: timeEntriesKey(orgId, projectId, taskId),
    queryFn: () => listTimeEntries(accessToken, orgId, projectId, taskId),
    enabled: Boolean(task),
  });
  const timerQuery = useQuery({
    queryKey: timerKey(orgId),
    queryFn: () => getOrgTimer(accessToken, orgId),
    enabled: Boolean(accessToken && orgId),
  });

  const timer = timerQuery.data?.timer ?? null;
  const runningOnThis = Boolean(timer && timer.taskId === taskId && timer.endedAt === null);
  const runningElsewhere = Boolean(timer && timer.taskId !== taskId && timer.endedAt === null);
  const elsewhereCached = runningElsewhere && timer ? findTaskOnBoard(board, timer.taskId) : undefined;
  const elsewhereQuery = useQuery({
    queryKey: ["task", orgId, timer?.projectId, timer?.taskId],
    queryFn: () => getTask(accessToken, orgId, timer!.projectId, timer!.taskId),
    enabled: Boolean(runningElsewhere && timer && !elsewhereCached),
  });
  const elsewhereTitle = elsewhereCached?.title ?? elsewhereQuery.data?.title ?? null;

  const elapsed = useElapsedSeconds(runningOnThis ? timer?.startedAt ?? null : null, runningOnThis);

  const writeTasks = canMutateTask(role, userId, task?.createdByUserId);
  const createLabels = canCreateLabels(role);
  const writeComments = canWriteComments(role);
  const writeAttachments = canWriteAttachments(role);
  const writeTime = canWriteTime(role);

  const mergeBoard = (updated: BoardTask) => {
    queryClient.setQueriesData<BoardData>({ queryKey: boardQueryPrefix(orgId, projectId) }, (current) =>
      current ? mergeMovedTask(current, updated) : current,
    );
    queryClient.setQueryData(["task", orgId, projectId, updated.id], updated);
    void queryClient.invalidateQueries({ queryKey: historyKey(orgId, projectId, taskId) });
  };

  const invalidateTaskLists = () => {
    void queryClient.invalidateQueries({ queryKey: boardQueryPrefix(orgId, projectId) });
    void queryClient.invalidateQueries({ queryKey: tableTasksQueryPrefix(orgId, projectId) });
    void queryClient.invalidateQueries({
      queryKey: ["project-task-children", orgId, projectId, taskId],
    });
  };

  const childrenQuery = useQuery({
    queryKey: ["project-task-children", orgId, projectId, taskId],
    queryFn: () =>
      listProjectTasks(accessToken, orgId, projectId, {
        parentTaskId: taskId,
        limit: 100,
        offset: 0,
      }),
    enabled: Boolean(accessToken && orgId && projectId && taskId && !board),
  });

  const patchMutation = useMutation({
    mutationFn: (body: {
      title?: string;
      description?: string;
      taskListId?: string;
      assigneeUserIds?: string[];
      dueDate?: string | null;
      startDate?: string | null;
      priority?: TaskPriority;
      labelIds?: string[];
    }) => patchTask(accessToken, orgId, projectId, taskId, body),
    onSuccess: (updated, variables) => {
      mergeBoard(updated);
      // The panel sits on top of the Table or Gantt page; refresh whichever is
      // mounted so its rows/bars show the edit (title, dates, priority, assignees).
      void queryClient.invalidateQueries({ queryKey: tableTasksQueryPrefix(orgId, projectId) });
      void queryClient.invalidateQueries({ queryKey: ganttQueryKey(orgId, projectId) });
      if (variables.taskListId) {
        invalidateTaskLists();
      }
    },
  });

  const createLabelMutation = useMutation({
    mutationFn: (input: { name: string; color: string }) =>
      createLabel(accessToken, orgId, projectId, input),
    onSuccess: (label: BoardLabel) => {
      queryClient.setQueriesData<BoardData>({ queryKey: boardQueryPrefix(orgId, projectId) }, (current) => {
        if (!current) {
          return current;
        }
        if (current.labels.some((row) => row.id === label.id)) {
          return current;
        }
        return { ...current, labels: [...current.labels, label] };
      });
    },
  });

  const deleteLabelMutation = useMutation({
    mutationFn: (labelId: string) => deleteLabel(accessToken, orgId, projectId, labelId),
    onSuccess: (_deleted, labelId) => {
      const strip = (labels: BoardLabel[]) => labels.filter((row) => row.id !== labelId);
      queryClient.setQueriesData<BoardData>({ queryKey: boardQueryPrefix(orgId, projectId) }, (current) => {
        if (!current) {
          return current;
        }
        return {
          ...current,
          labels: strip(current.labels),
          lists: current.lists.map((list) => ({
            ...list,
            tasks: list.tasks.map((row) => ({ ...row, labels: strip(row.labels) })),
          })),
        };
      });
      queryClient.setQueriesData<BoardTask>({ queryKey: ["task", orgId, projectId] }, (current) =>
        current ? { ...current, labels: strip(current.labels) } : current,
      );
    },
  });

  const labelUsageCount = useCallback(
    (labelId: string) => {
      if (!board) {
        return 0;
      }
      return board.lists.reduce(
        (count, list) => count + list.tasks.filter((row) => row.labels.some((label) => label.id === labelId)).length,
        0,
      );
    },
    [board],
  );

  const subtaskMutation = useMutation({
    mutationFn: (title: string) =>
      createTask(accessToken, orgId, projectId, {
        title,
        stageId: task!.stageId,
        taskListId: task!.taskListId,
        parentTaskId: taskId,
      }),
    onSuccess: () => {
      invalidateTaskLists();
      void queryClient.invalidateQueries({ queryKey: historyKey(orgId, projectId, taskId) });
    },
  });

  const commentCreate = useMutation({
    mutationFn: (input: { body: string; attachmentIds?: string[] }) =>
      createComment(accessToken, orgId, projectId, taskId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: commentsKey(orgId, projectId, taskId) });
      void queryClient.invalidateQueries({ queryKey: attachmentsKey(orgId, projectId, taskId) });
      void queryClient.invalidateQueries({ queryKey: historyKey(orgId, projectId, taskId) });
      invalidateTaskLists();
    },
  });
  const commentPatch = useMutation({
    mutationFn: (input: { commentId: string; body: string; attachmentIds?: string[] }) =>
      patchComment(accessToken, orgId, projectId, taskId, input.commentId, {
        body: input.body,
        attachmentIds: input.attachmentIds,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: commentsKey(orgId, projectId, taskId) });
      void queryClient.invalidateQueries({ queryKey: attachmentsKey(orgId, projectId, taskId) });
      void queryClient.invalidateQueries({ queryKey: historyKey(orgId, projectId, taskId) });
    },
  });
  const commentDelete = useMutation({
    mutationFn: (commentId: string) => deleteComment(accessToken, orgId, projectId, taskId, commentId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: commentsKey(orgId, projectId, taskId) });
      void queryClient.invalidateQueries({ queryKey: historyKey(orgId, projectId, taskId) });
      invalidateTaskLists();
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async ({ file, purpose }: { file: File; purpose?: "files" }) => {
      const contentType = declaredContentType(file);
      if (!contentType) {
        throw new ApiError("ATTACHMENT_INVALID_TYPE", 400);
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        throw new ApiError("ATTACHMENT_TOO_LARGE", 400);
      }
      const started = await initiateUpload(accessToken, orgId, projectId, taskId, {
        filename: file.name,
        contentType,
        byteSize: file.size,
      });
      await putPresignedFile(started.uploadUrl, file, started.requiredHeaders);
      return completeUpload(accessToken, orgId, projectId, taskId, {
        attachmentId: started.attachmentId,
        filename: file.name,
        contentType,
        byteSize: file.size,
        ...(purpose ? { purpose } : {}),
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: historyKey(orgId, projectId, taskId) });
    },
  });

  const uploadForFiles = async (file: File) => {
    const attachment = await uploadMutation.mutateAsync({ file, purpose: "files" });
    void queryClient.invalidateQueries({ queryKey: attachmentsKey(orgId, projectId, taskId) });
    return attachment;
  };

  /** Comment drafts stay commentId-null until linked - skip Files list refresh. */
  const uploadForComment = async (file: File) => uploadMutation.mutateAsync({ file });

  const downloadMutation = useMutation({
    mutationFn: async (attachment: TaskAttachment) => {
      const data = await downloadAttachment(accessToken, orgId, projectId, taskId, attachment.id);
      window.open(data.downloadUrl, "_blank", "noopener,noreferrer");
    },
  });

  const deleteAttachmentMutation = useMutation({
    mutationFn: (attachmentId: string) =>
      deleteAttachment(accessToken, orgId, projectId, taskId, attachmentId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: attachmentsKey(orgId, projectId, taskId) });
      void queryClient.invalidateQueries({ queryKey: commentsKey(orgId, projectId, taskId) });
      void queryClient.invalidateQueries({ queryKey: historyKey(orgId, projectId, taskId) });
    },
  });

  const previewAttachmentUrl = useCallback(
    async (attachment: TaskAttachment) => {
      const data = await downloadAttachment(accessToken, orgId, projectId, taskId, attachment.id);
      return data.downloadUrl;
    },
    [accessToken, orgId, projectId, taskId],
  );

  const startMutation = useMutation({
    mutationFn: () => startTimer(accessToken, orgId, projectId, taskId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: timerKey(orgId) });
      void queryClient.invalidateQueries({ queryKey: timeEntriesKey(orgId, projectId, taskId) });
    },
  });
  const stopMutation = useMutation({
    mutationFn: () => stopTimer(accessToken, orgId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: timerKey(orgId) });
      void queryClient.invalidateQueries({ queryKey: timeEntriesKey(orgId, projectId, taskId) });
      void queryClient.invalidateQueries({ queryKey: historyKey(orgId, projectId, taskId) });
      invalidateTaskLists();
    },
  });
  const manualMutation = useMutation({
    mutationFn: (input: { startedAt: string; endedAt: string; billable: boolean }) =>
      createManualEntry(accessToken, orgId, projectId, taskId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: timeEntriesKey(orgId, projectId, taskId) });
      void queryClient.invalidateQueries({ queryKey: historyKey(orgId, projectId, taskId) });
      invalidateTaskLists();
    },
  });

  const subtasks = useMemo(() => {
    if (board) {
      return board.lists.flatMap((list) => list.tasks).filter((row) => row.parentTaskId === taskId);
    }
    return childrenQuery.data?.tasks ?? [];
  }, [board, taskId, childrenQuery.data]);

  const sectionError = (error: unknown, fallback: string) => {
    if (error instanceof ApiError && error.code === "TIME_TIMER_ALREADY_RUNNING") {
      return elsewhereTitle
        ? t("timerRunningElsewhere", { title: elsewhereTitle })
        : t("timerRunningElsewhereUnknown");
    }
    if (error instanceof ApiError) {
      return tc(`errors.${error.code}`, { defaultValue: fallback });
    }
    return fallback;
  };

  const missing = taskQuery.isError && !cached && !task;
  const loggedSeconds = totalLoggedSeconds(timeQuery.data ?? [], runningOnThis ? elapsed : 0);

  const filesSection =
    task && !missing ? (
      <AttachmentsSection
        attachments={attachmentsQuery.data ?? []}
        canWrite={writeAttachments}
        pending={uploadMutation.isPending || deleteAttachmentMutation.isPending}
        error={
          uploadMutation.isError
            ? sectionError(uploadMutation.error, t("errors.uploadFailed"))
            : downloadMutation.isError
              ? sectionError(downloadMutation.error, t("errors.downloadFailed"))
              : deleteAttachmentMutation.isError
                ? sectionError(deleteAttachmentMutation.error, t("errors.deleteFailed"))
                : attachmentsQuery.isError
                  ? sectionError(attachmentsQuery.error, t("errors.downloadFailed"))
                  : undefined
        }
        onUpload={async (file) => {
          await uploadForFiles(file);
        }}
        onDownload={async (attachment) => {
          await downloadMutation.mutateAsync(attachment);
        }}
        onDelete={async (attachment) => {
          await deleteAttachmentMutation.mutateAsync(attachment.id);
        }}
        onPreviewUrl={previewAttachmentUrl}
        onOpenProof={(attachment) => {
          navigate(`/projects/${projectId}/proof/${taskId}/${attachment.id}`, {
            state: { from: `${location.pathname}${location.search}` },
          });
        }}
      />
    ) : null;

  return (
    <div className="fixed inset-0 z-40 flex items-stretch justify-stretch p-0 sm:items-center sm:justify-center sm:p-4">
      <button
        type="button"
        className="absolute inset-0 bg-neutral-900/20"
        aria-label={t("close")}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className="relative z-10 flex h-full w-full flex-col border-0 border-neutral-200 bg-white sm:h-[min(90vh,52rem)] sm:w-[min(96vw,72rem)] sm:border"
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-detail-title"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-neutral-200 px-4 py-3">
          <div className="min-w-0 flex-1">
            {stackParentTitle ? (
              <button
                type="button"
                onClick={onBackToParent}
                className="mb-1 block max-w-full truncate text-left text-caption font-medium text-brand-500 hover:text-brand-600"
              >
                {t("backToParent", { title: stackParentTitle })}
              </button>
            ) : null}
            <h2 id="task-detail-title" className="pt-0.5 text-label font-medium text-neutral-500">
              {task ? `#${task.number}` : t("loading")}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 text-caption font-medium text-neutral-700 hover:text-neutral-900"
          >
            {t("close")}
          </button>
        </header>
        {missing ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <h3 className="text-heading font-semibold text-neutral-900">{t("notFoundTitle")}</h3>
            <p className="mt-2 text-body text-neutral-700">{t("notFoundBody")}</p>
          </div>
        ) : !task ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <p className="text-body text-neutral-700">{t("loading")}</p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 lg:w-[58%] lg:flex-none">
              <TaskFields
                task={task}
                members={members}
                labels={board?.labels ?? task.labels}
                taskLists={taskLists}
                timeZone={timeZone}
                canWrite={writeTasks}
                canCreateLabels={createLabels}
                canDeleteLabels={createLabels}
                pending={
                  patchMutation.isPending || createLabelMutation.isPending || deleteLabelMutation.isPending
                }
                error={patchMutation.isError ? sectionError(patchMutation.error, t("errors.saveFailed")) : undefined}
                loggedTime={t("loggedTime", { duration: formatDuration(loggedSeconds) })}
                afterDescription={filesSection}
                labelUsageCount={labelUsageCount}
                onPatch={async (body) => {
                  await patchMutation.mutateAsync(body);
                }}
                onCreateLabel={async (input) => createLabelMutation.mutateAsync(input)}
                onDeleteLabel={async (labelId) => {
                  await deleteLabelMutation.mutateAsync(labelId);
                }}
              />
              <TimeSection
                hideTitle
                entries={timeQuery.data ?? []}
                members={members}
                timeZone={timeZone}
                canWrite={writeTime}
                runningOnThis={runningOnThis}
                runningElsewhereTitle={runningElsewhere ? (elsewhereTitle ?? "") : null}
                elapsedSeconds={elapsed}
                pending={startMutation.isPending || stopMutation.isPending || manualMutation.isPending}
                error={
                  startMutation.isError
                    ? sectionError(startMutation.error, t("errors.timerFailed"))
                    : stopMutation.isError
                      ? sectionError(stopMutation.error, t("errors.timerFailed"))
                      : manualMutation.isError
                        ? sectionError(manualMutation.error, t("errors.manualFailed"))
                        : timeQuery.isError
                          ? sectionError(timeQuery.error, t("errors.timerFailed"))
                          : undefined
                }
                onStart={async () => {
                  await startMutation.mutateAsync();
                }}
                onStop={async () => {
                  await stopMutation.mutateAsync();
                }}
                onStopOther={async () => {
                  await stopMutation.mutateAsync();
                }}
                onManual={async (startedAt, endedAt, billable) => {
                  await manualMutation.mutateAsync({ startedAt, endedAt, billable });
                }}
              />
              <SubtaskList
                subtasks={subtasks}
                canWrite={writeTasks}
                nestedBlocked={Boolean(task.parentTaskId)}
                pending={subtaskMutation.isPending}
                error={
                  subtaskMutation.isError ? sectionError(subtaskMutation.error, t("errors.saveFailed")) : undefined
                }
                onOpen={onOpenSubtask}
                onCreate={async (title) => {
                  await subtaskMutation.mutateAsync(title);
                }}
              />
            </div>
            <section className="flex min-h-64 flex-1 flex-col border-t border-neutral-200 lg:min-h-0 lg:w-[42%] lg:flex-none lg:border-t-0 lg:border-l">
              <div className="flex shrink-0 gap-1 border-b border-neutral-200 px-4">
                <button
                  type="button"
                  className={`px-3 py-1.5 text-label ${
                    activityTab === "comments"
                      ? "border-b-2 border-brand-500 bg-brand-50 font-medium text-brand-500"
                      : "text-neutral-700 hover:text-neutral-900"
                  }`}
                  onClick={() => setActivityTab("comments")}
                >
                  {t("commentsTitle")}
                </button>
                <button
                  type="button"
                  className={`px-3 py-1.5 text-label ${
                    activityTab === "history"
                      ? "border-b-2 border-brand-500 bg-brand-50 font-medium text-brand-500"
                      : "text-neutral-700 hover:text-neutral-900"
                  }`}
                  onClick={() => setActivityTab("history")}
                >
                  {t("historyTitle")}
                </button>
              </div>
              {activityTab === "comments" ? (
                <CommentsSection
                  layout="pane"
                  comments={commentsQuery.data ?? []}
                  members={members}
                  userId={userId}
                  role={role}
                  timeZone={timeZone}
                  canWrite={writeComments}
                  hideChrome
                  pending={
                    commentCreate.isPending ||
                    commentPatch.isPending ||
                    commentDelete.isPending ||
                    uploadMutation.isPending ||
                    deleteAttachmentMutation.isPending
                  }
                  error={
                    commentCreate.isError || commentPatch.isError || commentDelete.isError || deleteAttachmentMutation.isError
                      ? sectionError(
                          commentCreate.error ??
                            commentPatch.error ??
                            commentDelete.error ??
                            deleteAttachmentMutation.error,
                          t("errors.commentFailed"),
                        )
                      : commentsQuery.isError
                        ? sectionError(commentsQuery.error, t("errors.commentFailed"))
                        : undefined
                  }
                  onCreate={async (body, attachmentIds) => {
                    await commentCreate.mutateAsync({ body, attachmentIds });
                  }}
                  onPatch={async (commentId, body, attachmentIds) => {
                    await commentPatch.mutateAsync({ commentId, body, attachmentIds });
                  }}
                  onDelete={async (commentId) => {
                    await commentDelete.mutateAsync(commentId);
                  }}
                  onRemoveAttachment={async (attachment) => {
                    await deleteAttachmentMutation.mutateAsync(attachment.id);
                  }}
                  onUploadFile={async (file) => uploadForComment(file)}
                  onPreviewUrl={previewAttachmentUrl}
                  onOpenAttachment={async (attachment) => {
                    await downloadMutation.mutateAsync(attachment);
                  }}
                />
              ) : (
                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                  <HistorySection
                    entries={historyQuery.data ?? []}
                    members={members}
                    timeZone={timeZone}
                    pending={historyQuery.isLoading}
                    error={
                      historyQuery.isError ? sectionError(historyQuery.error, t("errors.historyFailed")) : undefined
                    }
                  />
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
