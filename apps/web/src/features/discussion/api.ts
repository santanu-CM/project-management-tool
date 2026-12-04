import { apiRequest } from "../../lib/api";
import { putPresignedFile } from "../task-detail/api";

export type DiscussionUser = {
  id: string;
  name: string;
};

export type DiscussionCategory = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  color: string;
  position: number;
  createdAt: string;
  updatedAt: string;
};

export type DiscussionCategoryBrief = {
  id: string;
  name: string;
  color: string;
  position: number;
};

export type DiscussionLifecycle = "active" | "archived" | "trashed";
export type DiscussionVisibility = "public" | "private";

export type DiscussionTopic = {
  id: string;
  orgId: string;
  projectId: string;
  title: string;
  visibility: DiscussionVisibility;
  participantCount: number;
  categoryId: string | null;
  createdByUserId: string | null;
  archivedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  createdBy: DiscussionUser | null;
  category: DiscussionCategoryBrief | null;
};

export type DiscussionReactionType =
  | "thumbs_up"
  | "heart"
  | "laugh"
  | "celebrate"
  | "eyes"
  | "check";

export type ReactionSummary = {
  type: DiscussionReactionType;
  count: number;
  reactedByMe: boolean;
};

export type DiscussionMessage = {
  id: string;
  orgId: string;
  discussionId: string;
  parentMessageId: string | null;
  authorId: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  author: DiscussionUser;
  /** Present on top-level messages only. */
  replyCount?: number;
  /** Fixed type order; types nobody chose are omitted. */
  reactions: ReactionSummary[];
  /** Metadata only; read URLs come from getAttachmentUrls / downloadAttachment. */
  attachments: DiscussionAttachment[];
};

export type DiscussionAttachment = {
  id: string;
  discussionId: string;
  /** Null while the upload is the uploader's unsent draft. */
  messageId: string | null;
  uploadedByUserId: string;
  originalFilename: string;
  contentType: string;
  byteSize: number;
  version?: number;
  approvalStatus?: "pending" | "approved" | "rejected";
  proofRootId?: string | null;
  createdAt: string;
};

function base(orgId: string, projectId: string) {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/discussions`;
}

/** initiate -> direct PUT to storage -> complete (server verifies size + content). */
export async function uploadDiscussionFile(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  file: File,
  contentType: string,
) {
  const declaration = { filename: file.name, contentType, byteSize: file.size };
  const started = await apiRequest<{
    attachmentId: string;
    uploadUrl: string;
    requiredHeaders: Record<string, string>;
    expiresAt: string;
  }>(`${base(orgId, projectId)}/${discussionId}/attachments/uploads`, {
    method: "POST",
    accessToken,
    orgId,
    body: declaration,
  });
  await putPresignedFile(started.uploadUrl, file, started.requiredHeaders);
  return apiRequest<DiscussionAttachment>(`${base(orgId, projectId)}/${discussionId}/attachments`, {
    method: "POST",
    accessToken,
    orgId,
    body: { ...declaration, attachmentId: started.attachmentId },
  });
}

export function getAttachmentUrls(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  ids: string[],
) {
  return apiRequest<{ urls: { id: string; url: string; expiresAt: string }[] }>(
    `${base(orgId, projectId)}/${discussionId}/attachments/urls?ids=${ids.map(encodeURIComponent).join(",")}`,
    { accessToken, orgId },
  );
}

export function downloadAttachment(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
  /** `attachment`: the URL saves the file under its original filename instead of opening it. */
  disposition?: "attachment",
) {
  const query = disposition ? `?disposition=${disposition}` : "";
  return apiRequest<{ id: string; downloadUrl: string; expiresAt: string }>(
    `${base(orgId, projectId)}/${discussionId}/attachments/${attachmentId}/download${query}`,
    { accessToken, orgId },
  );
}

export function deleteAttachment(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  attachmentId: string,
) {
  return apiRequest<{ id: string }>(
    `${base(orgId, projectId)}/${discussionId}/attachments/${attachmentId}`,
    { method: "DELETE", accessToken, orgId },
  );
}

function categoriesBase(orgId: string, projectId: string) {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/discussion-categories`;
}

export function listDiscussions(
  accessToken: string,
  orgId: string,
  projectId: string,
  query: {
    limit?: number;
    cursor?: string | null;
    lifecycle?: DiscussionLifecycle;
    categoryId?: string | null;
    uncategorized?: boolean;
  } = {},
) {
  const params = new URLSearchParams();
  if (query.limit) params.set("limit", String(query.limit));
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.lifecycle) params.set("lifecycle", query.lifecycle);
  if (query.categoryId) params.set("categoryId", query.categoryId);
  if (query.uncategorized) params.set("uncategorized", "true");
  const qs = params.toString();
  return apiRequest<{ discussions: DiscussionTopic[]; nextCursor: string | null }>(
    `${base(orgId, projectId)}${qs ? `?${qs}` : ""}`,
    { accessToken, orgId },
  );
}

export function createDiscussion(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: {
    title: string;
    categoryId?: string | null;
    visibility?: DiscussionVisibility;
    participantUserIds?: string[];
  },
) {
  return apiRequest<DiscussionTopic>(base(orgId, projectId), {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function getDiscussion(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
) {
  return apiRequest<DiscussionTopic>(`${base(orgId, projectId)}/${discussionId}`, {
    accessToken,
    orgId,
  });
}

export function patchDiscussion(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  body: {
    title?: string;
    categoryId?: string | null;
    visibility?: DiscussionVisibility;
    participantUserIds?: string[];
  },
) {
  return apiRequest<DiscussionTopic>(`${base(orgId, projectId)}/${discussionId}`, {
    method: "PATCH",
    accessToken,
    orgId,
    body,
  });
}

export function archiveDiscussion(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
) {
  return apiRequest<DiscussionTopic>(`${base(orgId, projectId)}/${discussionId}/archive`, {
    method: "POST",
    accessToken,
    orgId,
  });
}

export function unarchiveDiscussion(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
) {
  return apiRequest<DiscussionTopic>(`${base(orgId, projectId)}/${discussionId}/unarchive`, {
    method: "POST",
    accessToken,
    orgId,
  });
}

export function trashDiscussion(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
) {
  return apiRequest<DiscussionTopic>(`${base(orgId, projectId)}/${discussionId}/trash`, {
    method: "POST",
    accessToken,
    orgId,
  });
}

export function restoreDiscussion(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
) {
  return apiRequest<DiscussionTopic>(`${base(orgId, projectId)}/${discussionId}/restore`, {
    method: "POST",
    accessToken,
    orgId,
  });
}

export function listCategories(accessToken: string, orgId: string, projectId: string) {
  return apiRequest<{ categories: DiscussionCategory[] }>(categoriesBase(orgId, projectId), {
    accessToken,
    orgId,
  });
}

export function createCategory(
  accessToken: string,
  orgId: string,
  projectId: string,
  body: { name: string; color?: string },
) {
  return apiRequest<DiscussionCategory>(categoriesBase(orgId, projectId), {
    method: "POST",
    accessToken,
    orgId,
    body,
  });
}

export function patchCategory(
  accessToken: string,
  orgId: string,
  projectId: string,
  categoryId: string,
  body: { name?: string; color?: string; position?: number },
) {
  return apiRequest<DiscussionCategory>(`${categoriesBase(orgId, projectId)}/${categoryId}`, {
    method: "PATCH",
    accessToken,
    orgId,
    body,
  });
}

export function deleteCategory(
  accessToken: string,
  orgId: string,
  projectId: string,
  categoryId: string,
) {
  return apiRequest<{ id: string }>(`${categoriesBase(orgId, projectId)}/${categoryId}`, {
    method: "DELETE",
    accessToken,
    orgId,
  });
}

export function listMessages(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  query: { limit?: number; cursor?: string | null } = {},
) {
  const params = new URLSearchParams();
  if (query.limit) params.set("limit", String(query.limit));
  if (query.cursor) params.set("cursor", query.cursor);
  const qs = params.toString();
  return apiRequest<{ messages: DiscussionMessage[]; nextCursor: string | null }>(
    `${base(orgId, projectId)}/${discussionId}/messages${qs ? `?${qs}` : ""}`,
    { accessToken, orgId },
  );
}

export function createMessage(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  body: { body: string; mentionUserIds?: string[]; attachmentIds?: string[] },
) {
  return apiRequest<DiscussionMessage>(
    `${base(orgId, projectId)}/${discussionId}/messages`,
    { method: "POST", accessToken, orgId, body },
  );
}

export function listReplies(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  parentMessageId: string,
  query: { limit?: number; cursor?: string | null } = {},
) {
  const params = new URLSearchParams();
  if (query.limit) params.set("limit", String(query.limit));
  if (query.cursor) params.set("cursor", query.cursor);
  const qs = params.toString();
  return apiRequest<{ messages: DiscussionMessage[]; nextCursor: string | null }>(
    `${base(orgId, projectId)}/${discussionId}/messages/${parentMessageId}/replies${qs ? `?${qs}` : ""}`,
    { accessToken, orgId },
  );
}

export function createReply(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  parentMessageId: string,
  body: { body: string; mentionUserIds?: string[]; attachmentIds?: string[] },
) {
  return apiRequest<DiscussionMessage>(
    `${base(orgId, projectId)}/${discussionId}/messages/${parentMessageId}/replies`,
    { method: "POST", accessToken, orgId, body },
  );
}

export function patchMessage(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  messageId: string,
  body: { body: string; attachmentIds?: string[]; removeAttachmentIds?: string[] },
) {
  return apiRequest<DiscussionMessage>(
    `${base(orgId, projectId)}/${discussionId}/messages/${messageId}`,
    { method: "PATCH", accessToken, orgId, body },
  );
}

export function deleteMessage(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  messageId: string,
) {
  return apiRequest<{ id: string }>(
    `${base(orgId, projectId)}/${discussionId}/messages/${messageId}`,
    { method: "DELETE", accessToken, orgId },
  );
}

export type ReactionResult = { messageId: string; reactions: ReactionSummary[] };

export function addReaction(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  messageId: string,
  type: DiscussionReactionType,
) {
  return apiRequest<ReactionResult>(
    `${base(orgId, projectId)}/${discussionId}/messages/${messageId}/reactions/${type}`,
    { method: "PUT", accessToken, orgId },
  );
}

export function removeReaction(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  messageId: string,
  type: DiscussionReactionType,
) {
  return apiRequest<ReactionResult>(
    `${base(orgId, projectId)}/${discussionId}/messages/${messageId}/reactions/${type}`,
    { method: "DELETE", accessToken, orgId },
  );
}

export type DiscussionSubscriber = {
  id: string;
  userId: string;
  createdAt: string;
  user: DiscussionUser;
};

export type DiscussionParticipant = {
  id: string;
  userId: string;
  createdAt: string;
  user: DiscussionUser;
};

export function listParticipants(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
) {
  return apiRequest<{ participants: DiscussionParticipant[] }>(
    `${base(orgId, projectId)}/${discussionId}/participants`,
    { accessToken, orgId },
  );
}

export function addParticipants(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  userIds: string[],
) {
  return apiRequest<DiscussionTopic>(`${base(orgId, projectId)}/${discussionId}/participants`, {
    method: "POST",
    accessToken,
    orgId,
    body: { userIds },
  });
}

export function removeParticipant(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  userId: string,
) {
  return apiRequest<DiscussionTopic>(
    `${base(orgId, projectId)}/${discussionId}/participants/${userId}`,
    { method: "DELETE", accessToken, orgId },
  );
}

export function listSubscribers(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
) {
  return apiRequest<{ subscribed: boolean; subscribers: DiscussionSubscriber[] }>(
    `${base(orgId, projectId)}/${discussionId}/subscribers`,
    { accessToken, orgId },
  );
}

export function subscribeMe(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
) {
  return apiRequest<{ subscribed: boolean }>(
    `${base(orgId, projectId)}/${discussionId}/subscribers/me`,
    { method: "POST", accessToken, orgId },
  );
}

export function unsubscribeMe(
  accessToken: string,
  orgId: string,
  projectId: string,
  discussionId: string,
) {
  return apiRequest<{ subscribed: boolean }>(
    `${base(orgId, projectId)}/${discussionId}/subscribers/me`,
    { method: "DELETE", accessToken, orgId },
  );
}
