import type { PrismaClient, ProofApprovalStatus } from "@prisma/client";
import { writeAuditLog, type AuditWriteInput } from "../../lib/audit.js";
import { pickLatestVersion, proofFamilyRootId } from "../proofing/proofing.family.js";
import { DiscussionMessageEmptyError } from "./discussions.attachments.js";

export type DiscussionAttachmentRecord = {
  id: string;
  orgId: string;
  projectId: string;
  discussionId: string;
  /** Null while the upload is a draft owned by its uploader. */
  messageId: string | null;
  uploadedByUserId: string;
  r2Key: string;
  originalFilename: string;
  contentType: string;
  byteSize: number;
  version: number;
  approvalStatus: ProofApprovalStatus;
  proofRootId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type DiscussionAttachmentsRepository = {
  findAttachment(
    orgId: string,
    discussionId: string,
    attachmentId: string,
  ): Promise<DiscussionAttachmentRecord | null>;
  createAttachment(input: {
    id: string;
    orgId: string;
    projectId: string;
    discussionId: string;
    uploadedByUserId: string;
    r2Key: string;
    originalFilename: string;
    contentType: string;
    byteSize: number;
    audit: AuditWriteInput;
  }): Promise<DiscussionAttachmentRecord>;
  /** Linked rows for the given messages in one query, oldest first. */
  listForMessages(
    orgId: string,
    discussionId: string,
    messageIds: string[],
  ): Promise<DiscussionAttachmentRecord[]>;
  /** Linked rows among `ids`; drafts and other discussions are excluded. */
  listLinkedByIds(
    orgId: string,
    discussionId: string,
    ids: string[],
  ): Promise<DiscussionAttachmentRecord[]>;
  /** Rows on a message and on its replies (what a message delete cascades). */
  listForMessageTree(
    orgId: string,
    discussionId: string,
    messageId: string,
  ): Promise<DiscussionAttachmentRecord[]>;
  /**
   * Deletes the row only if its link state still equals `expectedMessageId`.
   * A linked row may not be the last thing in a message with no text
   * (DiscussionMessageEmptyError). False when nothing was deleted.
   */
  deleteAttachment(input: {
    orgId: string;
    discussionId: string;
    attachmentId: string;
    expectedMessageId: string | null;
    audit: AuditWriteInput;
  }): Promise<boolean>;
  /** Whole proof version family + annotations. */
  deleteAttachmentFamily(
    orgId: string,
    discussionId: string,
    attachmentId: string,
    audit: AuditWriteInput,
  ): Promise<{ r2Keys: string[] } | null>;
};

const attachmentSelect = {
  id: true,
  orgId: true,
  projectId: true,
  discussionId: true,
  messageId: true,
  uploadedByUserId: true,
  r2Key: true,
  originalFilename: true,
  contentType: true,
  byteSize: true,
  version: true,
  approvalStatus: true,
  proofRootId: true,
  createdAt: true,
  updatedAt: true,
} as const;

export function createPrismaDiscussionAttachmentsRepository(
  prisma: PrismaClient,
): DiscussionAttachmentsRepository {
  return {
    async findAttachment(orgId, discussionId, attachmentId) {
      return prisma.discussionMessageAttachment.findFirst({
        where: { id: attachmentId, orgId, discussionId },
        select: attachmentSelect,
      });
    },

    async createAttachment(input) {
      return prisma.$transaction(async (tx) => {
        const row = await tx.discussionMessageAttachment.create({
          data: {
            id: input.id,
            orgId: input.orgId,
            projectId: input.projectId,
            discussionId: input.discussionId,
            uploadedByUserId: input.uploadedByUserId,
            r2Key: input.r2Key,
            originalFilename: input.originalFilename,
            contentType: input.contentType,
            byteSize: input.byteSize,
          },
          select: attachmentSelect,
        });
        await writeAuditLog(tx, input.audit);
        return row;
      });
    },

    async listForMessages(orgId, discussionId, messageIds) {
      if (messageIds.length === 0) {
        return [];
      }
      const rows = await prisma.discussionMessageAttachment.findMany({
        where: { orgId, discussionId, messageId: { in: messageIds } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: attachmentSelect,
      });
      const byFamily = new Map<string, DiscussionAttachmentRecord[]>();
      for (const row of rows) {
        const root = proofFamilyRootId(row);
        const list = byFamily.get(root) ?? [];
        list.push(row);
        byFamily.set(root, list);
      }
      const latest: DiscussionAttachmentRecord[] = [];
      for (const family of byFamily.values()) {
        const picked = pickLatestVersion(family);
        if (picked) latest.push(picked);
      }
      latest.sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
      );
      return latest;
    },

    async listLinkedByIds(orgId, discussionId, ids) {
      if (ids.length === 0) {
        return [];
      }
      return prisma.discussionMessageAttachment.findMany({
        where: { orgId, discussionId, id: { in: ids }, messageId: { not: null } },
        select: attachmentSelect,
      });
    },

    async listForMessageTree(orgId, discussionId, messageId) {
      const onTree = await prisma.discussionMessageAttachment.findMany({
        where: {
          orgId,
          discussionId,
          message: { OR: [{ id: messageId }, { parentMessageId: messageId }] },
        },
        select: attachmentSelect,
      });
      const rootIds = [...new Set(onTree.map((row) => proofFamilyRootId(row)))];
      if (rootIds.length === 0) {
        return [];
      }
      return prisma.discussionMessageAttachment.findMany({
        where: {
          orgId,
          discussionId,
          OR: rootIds.flatMap((rootId) => [{ id: rootId }, { proofRootId: rootId }]),
        },
        select: attachmentSelect,
      });
    },

    async deleteAttachment(input) {
      return prisma.$transaction(async (tx) => {
        if (input.expectedMessageId) {
          // Serialize with other edits of the same message so two removals
          // cannot both pass the "not the last file" check.
          const locked = await tx.$queryRaw<{ body: string }[]>`
            SELECT body FROM discussion_messages
            WHERE id = ${input.expectedMessageId}::uuid AND org_id = ${input.orgId}::uuid
            FOR UPDATE`;
          const remaining = await tx.discussionMessageAttachment.count({
            where: { orgId: input.orgId, messageId: input.expectedMessageId },
          });
          if ((locked[0]?.body ?? "").trim() === "" && remaining <= 1) {
            throw new DiscussionMessageEmptyError();
          }
        }
        const result = await tx.discussionMessageAttachment.deleteMany({
          where: {
            id: input.attachmentId,
            orgId: input.orgId,
            discussionId: input.discussionId,
            messageId: input.expectedMessageId,
          },
        });
        if (result.count === 0) {
          return false;
        }
        await writeAuditLog(tx, input.audit);
        return true;
      });
    },

    async deleteAttachmentFamily(orgId, discussionId, attachmentId, audit) {
      const row = await prisma.discussionMessageAttachment.findFirst({
        where: { id: attachmentId, orgId, discussionId },
        select: attachmentSelect,
      });
      if (!row) {
        return null;
      }
      const rootId = proofFamilyRootId(row);
      const members = await prisma.discussionMessageAttachment.findMany({
        where: {
          orgId,
          discussionId,
          OR: [{ id: rootId }, { proofRootId: rootId }],
        },
        select: { id: true, r2Key: true },
      });
      await prisma.$transaction(async (tx) => {
        await tx.discussionMessageAttachment.deleteMany({
          where: { id: { in: members.map((m) => m.id) } },
        });
        await writeAuditLog(tx, audit);
      });
      return { r2Keys: members.map((m) => m.r2Key) };
    },
  };
}
