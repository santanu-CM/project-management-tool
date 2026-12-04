import type { QueryKey } from "@tanstack/react-query";
import type { ProofAnnotation, ProofPermissions } from "./api";
import { annotationsKey, proofKey, taskAttachmentsKey, taskHistoryKey } from "./queryKeys";
import { isImageAttachmentType } from "../task-detail/files";

export function isPdfProofContentType(contentType: string): boolean {
  return contentType === "application/pdf";
}

export function isTaskFileProofable(contentType: string): boolean {
  return isImageAttachmentType(contentType) || isPdfProofContentType(contentType);
}

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };

/** Boxes smaller than this (fraction of the image) are treated as a stray click. */
export const MIN_BOX = 0.01;
const KEY_STEP = 0.02;
const KEY_STEP_LARGE = 0.1;

export const ZOOM_LEVELS = [0.5, 0.75, 1, 1.5, 2, 3] as const;

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Client coordinates -> normalized 0–1 image coordinates. */
export function pointFromClient(
  bounds: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): Point {
  if (bounds.width <= 0 || bounds.height <= 0) {
    return { x: 0, y: 0 };
  }
  return {
    x: round6(clamp01((clientX - bounds.left) / bounds.width)),
    y: round6(clamp01((clientY - bounds.top) / bounds.height)),
  };
}

/** Two corners in any order -> a box inside the image, or null when too small. */
export function boxFromCorners(a: Point, b: Point): Box | null {
  const x = round6(Math.min(a.x, b.x));
  const y = round6(Math.min(a.y, b.y));
  const width = round6(Math.min(Math.abs(a.x - b.x), 1 - x));
  const height = round6(Math.min(Math.abs(a.y - b.y), 1 - y));
  if (width < MIN_BOX || height < MIN_BOX) {
    return null;
  }
  return { x, y, width, height };
}

/** Arrow-key movement for the keyboard placement cursor. Returns null for other keys. */
export function moveCursor(point: Point, key: string, large: boolean): Point | null {
  const step = large ? KEY_STEP_LARGE : KEY_STEP;
  switch (key) {
    case "ArrowLeft":
      return { x: round6(clamp01(point.x - step)), y: point.y };
    case "ArrowRight":
      return { x: round6(clamp01(point.x + step)), y: point.y };
    case "ArrowUp":
      return { x: point.x, y: round6(clamp01(point.y - step)) };
    case "ArrowDown":
      return { x: point.x, y: round6(clamp01(point.y + step)) };
    default:
      return null;
  }
}

export function nextZoom(current: number, direction: 1 | -1): number {
  const index = ZOOM_LEVELS.findIndex((level) => level >= current);
  const at = index < 0 ? ZOOM_LEVELS.length - 1 : index;
  const next = Math.min(ZOOM_LEVELS.length - 1, Math.max(0, at + direction));
  return ZOOM_LEVELS[next];
}

/**
 * Which way the composer opens from its anchor. It always opens below: overflow
 * past the top of the stage cannot be scrolled to, overflow past the bottom can.
 */
export function popoverSide(anchor: Point): "left" | "right" {
  return anchor.x > 0.5 ? "left" : "right";
}

export function canEditAnnotation(annotation: ProofAnnotation, userId: string | null): boolean {
  return userId !== null && annotation.author.id === userId;
}

export function canDeleteAnnotation(
  annotation: ProofAnnotation,
  userId: string | null,
  permissions: ProofPermissions | undefined,
): boolean {
  return canEditAnnotation(annotation, userId) || Boolean(permissions?.canModerate);
}

export function canResolveAnnotation(
  annotation: ProofAnnotation,
  userId: string | null,
  permissions: ProofPermissions | undefined,
): boolean {
  return canEditAnnotation(annotation, userId) || Boolean(permissions?.canResolveAny);
}

export function visibleAnnotations(rows: ProofAnnotation[], showResolved: boolean): ProofAnnotation[] {
  return showResolved ? rows : rows.filter((row) => row.resolvedAt === null);
}

type ProofEnvelope = {
  name?: string;
  payload?: {
    orgId?: string;
    projectId?: string;
    taskId?: string;
    attachmentId?: string;
    proofRootId?: string;
  };
};

/**
 * Query keys to refetch for a realtime proof event. Events carry IDs only, so
 * the client refetches through the API (which re-checks project visibility).
 */
export function proofEventInvalidations(env: ProofEnvelope, orgId: string): QueryKey[] {
  const payload = env.payload;
  if (!payload || payload.orgId !== orgId || !payload.projectId || !payload.taskId || !payload.attachmentId) {
    return [];
  }
  const { projectId, taskId, attachmentId } = payload;
  if (env.name === "proof_annotation_changed") {
    return [annotationsKey(orgId, projectId, taskId, attachmentId), taskHistoryKey(orgId, projectId, taskId)];
  }
  if (env.name === "proof_file_uploaded") {
    const keys: QueryKey[] = [
      taskAttachmentsKey(orgId, projectId, taskId),
      taskHistoryKey(orgId, projectId, taskId),
      proofKey(orgId, projectId, taskId, attachmentId),
    ];
    const rootId = payload.proofRootId;
    if (rootId && rootId !== attachmentId) {
      keys.push(proofKey(orgId, projectId, taskId, rootId));
    }
    return keys;
  }
  return [];
}

type DiscussionProofEnvelope = {
  name?: string;
  payload?: {
    orgId?: string;
    projectId?: string;
    discussionId?: string;
    attachmentId?: string;
    proofRootId?: string;
  };
};

/** Realtime invalidation for discussion proof events. */
export function discussionProofEventInvalidations(env: DiscussionProofEnvelope, orgId: string): QueryKey[] {
  const payload = env.payload;
  if (!payload || payload.orgId !== orgId || !payload.projectId || !payload.discussionId || !payload.attachmentId) {
    return [];
  }
  const { projectId, discussionId, attachmentId } = payload;
  const proofKey = ["discussion-proof", orgId, projectId, discussionId, attachmentId] as const;
  const annKey = ["discussion-proof-annotations", orgId, projectId, discussionId, attachmentId] as const;
  const messagesKey = ["discussion-messages", orgId, projectId, discussionId] as const;
  if (env.name === "discussion_proof_annotation_changed") {
    return [annKey, proofKey];
  }
  if (env.name === "discussion_proof_file_uploaded") {
    const keys: QueryKey[] = [messagesKey, proofKey];
    const rootId = payload.proofRootId;
    if (rootId && rootId !== attachmentId) {
      keys.push(["discussion-proof", orgId, projectId, discussionId, rootId]);
      keys.push(["discussion-proof-annotations", orgId, projectId, discussionId, rootId]);
    }
    return keys;
  }
  return [];
}
