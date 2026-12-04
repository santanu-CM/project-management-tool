import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, MapPin, Minus, MousePointer2, Plus, Square, Upload } from "lucide-react";
import { ApiError } from "../../lib/api";
import { useAuth } from "../auth/AuthContext";
import { useOrg } from "../shell/OrgContext";
import {
  completeDiscussionProofVersionUpload,
  createDiscussionProofAnnotation,
  deleteDiscussionProofAnnotation,
  getDiscussionProof,
  initiateDiscussionProofVersionUpload,
  listAllDiscussionProofAnnotations,
  patchDiscussionProofAnnotation,
  setDiscussionProofApproval,
  type NewAnnotation,
  type ProofAnnotation,
} from "./discussionProofApi";
import { declaredContentType, MAX_ATTACHMENT_BYTES } from "../task-detail/files";
import { AnnotationList } from "../proofing/AnnotationList";
import { isPdfProofContentType, nextZoom, visibleAnnotations, ZOOM_LEVELS } from "../proofing/proofHelpers";
import { ProofPdfStage } from "../proofing/ProofPdfStage";
import { ProofStage, type Tool } from "../proofing/ProofStage";
import { discussionProofAnnotationsKey, discussionProofKey } from "./discussionProofQueryKeys";
import { messagesKey } from "./queryKeys";

type Selection = { id: string; from: "stage" | "list" } | null;

export function DiscussionProofPage() {
  const { t } = useTranslation("proofing");
  const { t: tc } = useTranslation("common");
  const { projectId = "", discussionId = "", attachmentId = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { accessToken, user } = useAuth();
  const { orgId } = useOrg();
  const userId = user?.id ?? null;
  const timeZone = user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const enabled = Boolean(accessToken && orgId && projectId && discussionId && attachmentId);

  const [tool, setTool] = useState<Tool>("select");
  const [zoom, setZoom] = useState(1);
  const [showResolved, setShowResolved] = useState(false);
  const [selection, setSelection] = useState<Selection>(null);
  const [announcement, setAnnouncement] = useState("");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageAttempt, setImageAttempt] = useState(0);
  const [imageFailed, setImageFailed] = useState(false);
  const refreshedUrl = useRef<string | null>(null);
  const versionInputRef = useRef<HTMLInputElement>(null);

  const proofQuery = useQuery({
    queryKey: discussionProofKey(orgId ?? "", projectId, discussionId, attachmentId),
    queryFn: () => getDiscussionProof(accessToken!, orgId!, projectId, discussionId, attachmentId),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const annotationsQuery = useQuery({
    queryKey: discussionProofAnnotationsKey(orgId ?? "", projectId, discussionId, attachmentId),
    queryFn: () => listAllDiscussionProofAnnotations(accessToken!, orgId!, projectId, discussionId, attachmentId),
    enabled: enabled && proofQuery.isSuccess,
  });

  const proof = proofQuery.data;
  const isPdf = proof ? isPdfProofContentType(proof.attachment.contentType) : false;
  const permissions = proof?.permissions;
  const allAnnotations = useMemo(() => annotationsQuery.data ?? [], [annotationsQuery.data]);
  const shown = useMemo(() => visibleAnnotations(allAnnotations, showResolved), [allAnnotations, showResolved]);
  const openCount = allAnnotations.filter((row) => row.resolvedAt === null).length;
  const focusPage =
    selection?.id != null ? allAnnotations.find((row) => row.id === selection.id)?.page ?? null : null;
  const backTo =
    (location.state as { from?: string } | null)?.from ??
    `/projects/${projectId}/discussion/${discussionId}`;

  // Keep the first view URL for the life of the page; a refetched proof (new
  // signature) must not reload an image that is already on screen.
  useEffect(() => {
    setImageUrl(null);
    setImageFailed(false);
    refreshedUrl.current = null;
    setImageAttempt(0);
  }, [attachmentId]);

  useEffect(() => {
    if (proof && !imageUrl) setImageUrl(proof.viewUrl.url);
  }, [proof, imageUrl]);

  useEffect(() => {
    if (selection && !shown.some((row) => row.id === selection.id)) setSelection(null);
  }, [shown, selection]);

  useEffect(() => {
    if (tool === "select") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTool("select");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tool]);

  const onImageError = useCallback(async () => {
    // Expired or rejected presigned URL: fetch a fresh one once, then give up.
    if (imageUrl && refreshedUrl.current !== imageUrl) {
      refreshedUrl.current = imageUrl;
      const result = await proofQuery.refetch();
      if (result.data && result.data.viewUrl.url !== imageUrl) {
        setImageUrl(result.data.viewUrl.url);
        return;
      }
    }
    setImageFailed(true);
  }, [imageUrl, proofQuery]);

  const retryImage = async () => {
    setImageFailed(false);
    const result = await proofQuery.refetch();
    if (result.data) {
      refreshedUrl.current = null;
      setImageUrl(result.data.viewUrl.url);
      setImageAttempt((n) => n + 1);
    } else {
      setImageFailed(true);
    }
  };

  const invalidate = () => {
    if (!orgId) return;
    void queryClient.invalidateQueries({ queryKey: discussionProofKey(orgId, projectId, discussionId, attachmentId) });
    void queryClient.invalidateQueries({
      queryKey: discussionProofAnnotationsKey(orgId, projectId, discussionId, attachmentId),
    });
    void queryClient.invalidateQueries({ queryKey: messagesKey(orgId, projectId, discussionId) });
  };

  const approvalMutation = useMutation({
    mutationFn: (status: "approved" | "rejected") =>
      setDiscussionProofApproval(accessToken!, orgId!, projectId, discussionId, attachmentId, status),
    onSuccess: () => invalidate(),
  });

  const versionUploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const contentType = declaredContentType(file);
      if (!contentType) {
        throw new ApiError("ATTACHMENT_INVALID_TYPE", 400);
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        throw new ApiError("ATTACHMENT_TOO_LARGE", 400);
      }
      const started = await initiateDiscussionProofVersionUpload(accessToken!, orgId!, projectId, discussionId, attachmentId, {
        filename: file.name,
        contentType,
        byteSize: file.size,
      });
      const put = await fetch(started.uploadUrl, {
        method: "PUT",
        headers: started.requiredHeaders,
        body: file,
      });
      if (!put.ok) {
        throw new ApiError("ATTACHMENT_UPLOAD_INCOMPLETE", put.status);
      }
      return completeDiscussionProofVersionUpload(accessToken!, orgId!, projectId, discussionId, attachmentId, {
        attachmentId: started.attachmentId,
        filename: file.name,
        contentType,
        byteSize: file.size,
      });
    },
    onSuccess: (row) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({ queryKey: messagesKey(orgId, projectId, discussionId) });
      navigate(`/projects/${projectId}/discussion/${discussionId}/proof/${row.id}`, {
        state: location.state,
        replace: true,
      });
    },
  });

  const createMutation = useMutation({
    mutationFn: (input: NewAnnotation) =>
      createDiscussionProofAnnotation(accessToken!, orgId!, projectId, discussionId, attachmentId, input),
    onSuccess: (row) => {
      invalidate();
      setTool("select");
      setSelection({ id: row.id, from: "stage" });
      setAnnouncement(t("announce.created", { number: row.number }));
    },
  });
  const patchMutation = useMutation({
    mutationFn: (input: { row: ProofAnnotation; body?: string; resolved?: boolean }) =>
      patchDiscussionProofAnnotation(accessToken!, orgId!, projectId, discussionId, attachmentId, input.row.id, {
        body: input.body,
        resolved: input.resolved,
      }),
    onSuccess: (row, input) => {
      invalidate();
      if (input.resolved !== undefined) {
        setAnnouncement(t(input.resolved ? "announce.resolved" : "announce.reopened", { number: row.number }));
      }
    },
  });
  const deleteMutation = useMutation({
    mutationFn: (row: ProofAnnotation) =>
      deleteDiscussionProofAnnotation(accessToken!, orgId!, projectId, discussionId, attachmentId, row.id),
    onSuccess: (_data, row) => {
      invalidate();
      setAnnouncement(t("announce.deleted", { number: row.number }));
    },
    onError: invalidate,
  });

  const { reset: resetCreate } = createMutation;
  useEffect(() => {
    resetCreate();
  }, [tool, resetCreate]);

  const errorText = (error: unknown, fallback: string) =>
    error instanceof ApiError ? tc(`errors.${error.code}`, { defaultValue: fallback }) : fallback;

  if (!enabled || proofQuery.isPending) {
    return <p className="p-6 text-body text-neutral-700">{t("loading")}</p>;
  }

  if (proofQuery.isError || !proof) {
    return (
      <div className="p-6">
        <Link to={backTo} className="inline-flex items-center gap-1 text-caption font-medium text-brand-500 hover:text-brand-600">
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t("back")}
        </Link>
        <p role="alert" className="mt-4 text-body text-neutral-700">
          {errorText(proofQuery.error, t("loadFailed"))}
        </p>
      </div>
    );
  }

  const toolButton = (value: Tool, label: string, Icon: typeof MapPin) => (
    <button
      type="button"
      aria-pressed={tool === value}
      className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-caption font-medium ${
        tool === value ? "bg-brand-50 text-brand-700" : "text-neutral-700 hover:bg-neutral-100"
      }`}
      onClick={() => setTool(value)}
    >
      <Icon className="h-4 w-4" aria-hidden />
      {label}
    </button>
  );
  const iconButton = "inline-flex h-8 w-8 items-center justify-center rounded text-neutral-700 hover:bg-neutral-100 disabled:opacity-40";
  const busy = patchMutation.isPending || deleteMutation.isPending || approvalMutation.isPending;
  const approvalLabel =
    proof.attachment.approvalStatus === "approved"
      ? t("approvalApproved")
      : proof.attachment.approvalStatus === "rejected"
        ? t("approvalRejected")
        : t("approvalPending");
  const showReadOnlyBanner = !proof.isLatest || proof.attachment.approvalStatus !== "pending";
  const listError = patchMutation.isError
    ? errorText(patchMutation.error, t("errors.updateFailed"))
    : deleteMutation.isError
      ? errorText(deleteMutation.error, t("errors.deleteFailed"))
      : undefined;

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-y-auto lg:overflow-hidden">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-neutral-200 px-4 py-2">
        <Link
          to={backTo}
          className="inline-flex items-center gap-1 text-caption font-medium text-brand-500 hover:text-brand-600"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t("back")}
        </Link>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-label font-medium text-neutral-900" title={proof.attachment.originalFilename}>
            {proof.attachment.originalFilename}
          </h2>
          <p className="text-caption text-neutral-500">
            {t("versionLabel", { version: proof.attachment.version })} · {approvalLabel} ·{" "}
            {t("count", { count: allAnnotations.length })} · {t("openCount", { count: openCount })}
          </p>
        </div>
        {proof.versions.length > 1 ? (
          <label className="flex items-center gap-2 text-caption text-neutral-700">
            <span className="sr-only">{t("versionSwitcher")}</span>
            <select
              className="rounded border border-neutral-200 bg-white px-2 py-1.5 text-caption"
              value={attachmentId}
              onChange={(event) => {
                const nextId = event.target.value;
                if (nextId !== attachmentId) {
                  navigate(`/projects/${projectId}/discussion/${discussionId}/proof/${nextId}`, {
                    state: location.state,
                  });
                }
              }}
            >
              {proof.versions.map((row) => (
                <option key={row.id} value={row.id}>
                  {t("versionLabel", { version: row.version })} ({row.approvalStatus})
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {permissions?.canApprove ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              className="rounded bg-emerald-600 px-2.5 py-1.5 text-caption font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              disabled={approvalMutation.isPending}
              onClick={() => approvalMutation.mutate("approved")}
            >
              {t("approve")}
            </button>
            <button
              type="button"
              className="rounded bg-red-600 px-2.5 py-1.5 text-caption font-medium text-white hover:bg-red-700 disabled:opacity-50"
              disabled={approvalMutation.isPending}
              onClick={() => approvalMutation.mutate("rejected")}
            >
              {t("reject")}
            </button>
          </div>
        ) : null}
        {permissions?.canUploadVersion ? (
          <>
            <input
              ref={versionInputRef}
              type="file"
              className="sr-only"
              accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) versionUploadMutation.mutate(file);
              }}
            />
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded border border-neutral-200 px-2.5 py-1.5 text-caption font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
              disabled={versionUploadMutation.isPending}
              onClick={() => versionInputRef.current?.click()}
            >
              <Upload className="h-4 w-4" aria-hidden />
              {versionUploadMutation.isPending ? t("uploadVersionBusy") : t("uploadVersion")}
            </button>
          </>
        ) : null}
        <div role="toolbar" aria-label={t("toolbar.label")} className="flex flex-wrap items-center gap-1">
          {permissions?.canAnnotate ? (
            <>
              {toolButton("select", t("toolbar.select"), MousePointer2)}
              {toolButton("pin", t("toolbar.pin"), MapPin)}
              {toolButton("rect", t("toolbar.box"), Square)}
              <span aria-hidden className="mx-1 h-5 w-px bg-neutral-200" />
            </>
          ) : null}
          <button
            type="button"
            className={iconButton}
            aria-label={t("toolbar.zoomOut")}
            disabled={zoom <= ZOOM_LEVELS[0]}
            onClick={() => setZoom((z) => nextZoom(z, -1))}
          >
            <Minus className="h-4 w-4" aria-hidden />
          </button>
          <span className="w-12 text-center text-caption tabular-nums text-neutral-700" aria-live="polite">
            {t("toolbar.zoomLevel", { percent: Math.round(zoom * 100) })}
          </span>
          <button
            type="button"
            className={iconButton}
            aria-label={t("toolbar.zoomIn")}
            disabled={zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]}
            onClick={() => setZoom((z) => nextZoom(z, 1))}
          >
            <Plus className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            className="rounded px-2 py-1.5 text-caption font-medium text-neutral-700 hover:bg-neutral-100"
            onClick={() => setZoom(1)}
          >
            {t("toolbar.zoomFit")}
          </button>
          <label className="ml-2 inline-flex items-center gap-1.5 text-caption text-neutral-700">
            <input type="checkbox" checked={showResolved} onChange={(event) => setShowResolved(event.target.checked)} />
            {t("toolbar.showResolved")}
          </label>
        </div>
      </header>
      {showReadOnlyBanner ? (
        <p className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-caption text-amber-900" role="status">
          {t("readOnlyVersion")}
        </p>
      ) : null}
      <div className="flex flex-col lg:min-h-0 lg:flex-1 lg:flex-row">
        <div className="max-h-[70vh] min-h-[280px] overflow-auto bg-neutral-100 p-4 lg:max-h-none lg:min-h-0 lg:flex-1">
          {isPdf ? (
            <ProofPdfStage
              documentUrl={imageUrl}
              documentKey={`${imageAttempt}`}
              filename={proof.attachment.originalFilename}
              annotations={shown}
              selectedId={selection?.id ?? null}
              scrollToSelected={selection?.from === "list"}
              focusPage={focusPage}
              tool={tool}
              zoom={zoom}
              loadFailed={imageFailed}
              saving={createMutation.isPending}
              saveError={createMutation.isError ? errorText(createMutation.error, t("errors.createFailed")) : undefined}
              onSelect={(id) => setSelection(id ? { id, from: "stage" } : null)}
              onCancelTool={() => setTool("select")}
              onCreate={async (input) => {
                try {
                  await createMutation.mutateAsync(input);
                  return true;
                } catch {
                  return false;
                }
              }}
              onLoadError={() => void onImageError()}
              onRetryLoad={() => void retryImage()}
            />
          ) : (
            <ProofStage
              imageUrl={imageUrl}
              imageKey={`${imageAttempt}`}
              filename={proof.attachment.originalFilename}
              annotations={shown}
              selectedId={selection?.id ?? null}
              scrollToSelected={selection?.from === "list"}
              tool={tool}
              zoom={zoom}
              imageFailed={imageFailed}
              saving={createMutation.isPending}
              saveError={createMutation.isError ? errorText(createMutation.error, t("errors.createFailed")) : undefined}
              onSelect={(id) => setSelection(id ? { id, from: "stage" } : null)}
              onCancelTool={() => setTool("select")}
              onCreate={async (input) => {
                try {
                  await createMutation.mutateAsync(input);
                  return true;
                } catch {
                  return false;
                }
              }}
              onImageError={() => void onImageError()}
              onRetryImage={() => void retryImage()}
            />
          )}
        </div>
        <aside className="shrink-0 border-t border-neutral-200 bg-white lg:w-80 lg:overflow-y-auto lg:border-l lg:border-t-0">
          <AnnotationList
            annotations={shown}
            totalCount={allAnnotations.length}
            selectedId={selection?.id ?? null}
            scrollToSelected={selection?.from === "stage"}
            showPageNumbers={isPdf}
            userId={userId}
            permissions={permissions}
            timeZone={timeZone}
            busy={busy}
            error={listError}
            onSelect={(id) => setSelection({ id, from: "list" })}
            onSaveBody={async (row, body) => {
              try {
                await patchMutation.mutateAsync({ row, body });
                return true;
              } catch {
                return false;
              }
            }}
            onResolve={(row, resolved) => patchMutation.mutate({ row, resolved })}
            onDelete={(row) => {
              if (window.confirm(t("sidebar.deleteConfirm", { number: row.number }))) deleteMutation.mutate(row);
            }}
          />
        </aside>
      </div>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
