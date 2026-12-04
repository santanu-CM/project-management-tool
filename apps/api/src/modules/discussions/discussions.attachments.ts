import { sanitizeFilename } from "../attachments/attachments.files.js";

export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_ATTACHMENT_URL_BATCH = 50;

export function buildDiscussionAttachmentKey(input: {
  orgId: string;
  projectId: string;
  discussionId: string;
  attachmentId: string;
  filename: string;
}): string {
  return `orgs/${input.orgId}/projects/${input.projectId}/discussions/${input.discussionId}/attachments/${input.attachmentId}/${sanitizeFilename(input.filename)}`;
}

/** Thrown inside a message transaction when a requested link/unlink does not match owned rows. */
export class DiscussionAttachmentLinkError extends Error {
  constructor() {
    super("discussion attachment link mismatch");
    this.name = "DiscussionAttachmentLinkError";
  }
}

/** Thrown inside a message transaction when the result would exceed the per-message cap. */
export class DiscussionAttachmentLimitError extends Error {
  constructor() {
    super("discussion attachment limit exceeded");
    this.name = "DiscussionAttachmentLimitError";
  }
}

/** Thrown inside a message transaction when the result would have no text and no files. */
export class DiscussionMessageEmptyError extends Error {
  constructor() {
    super("discussion message would be empty");
    this.name = "DiscussionMessageEmptyError";
  }
}
