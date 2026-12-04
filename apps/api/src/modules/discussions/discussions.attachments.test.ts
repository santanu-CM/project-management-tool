import { describe, expect, it } from "vitest";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import { AuditAction, type AuditWriteInput } from "../../lib/audit.js";
import type { ObjectHead, ObjectStore } from "../../lib/object-store.js";
import {
  DiscussionAttachmentLimitError,
  DiscussionAttachmentLinkError,
  DiscussionMessageEmptyError,
  MAX_ATTACHMENTS_PER_MESSAGE,
} from "./discussions.attachments.js";
import type {
  DiscussionAttachmentRecord,
  DiscussionAttachmentsRepository,
} from "./discussions.attachments.repository.js";
import { noopDiscussionEventPublisher } from "./discussions.events.js";
import type {
  DiscussionMessageRecord,
  DiscussionRecord,
  DiscussionsRepository,
} from "./discussions.repository.js";
import { attachmentContentDisposition } from "../../lib/content-disposition.js";
import {
  attachmentDownloadQuerySchema,
  attachmentUrlsQuerySchema,
  createMessageBodySchema,
  patchMessageBodySchema,
} from "./discussions.schemas.js";
import { DiscussionsService, type Actor } from "./discussions.service.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const TOPIC = "00000000-0000-4000-8000-0000000000d1";
const OTHER_TOPIC = "00000000-0000-4000-8000-0000000000d2";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const CLIENT = "00000000-0000-4000-8000-000000000006";
const OTHER = "00000000-0000-4000-8000-000000000007";
const NOW = new Date("2026-10-01T12:00:00.000Z");

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(56)]);
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(55)]);

function actor(userId: string, role: OrgRole): Actor {
  return { orgId: ORG, projectId: PROJECT, userId, role };
}

class FakeStore implements ObjectStore {
  objects = new Map<string, Buffer>();
  presignedPutKeys: string[] = [];
  presignedGets: { key: string; expiresInSeconds: number; downloadFilename?: string }[] = [];
  deleted: string[] = [];
  failDeletes = false;
  async presignPut(input: { key: string }) {
    this.presignedPutKeys.push(input.key);
    return `https://minio.test/${input.key}?sig=put`;
  }
  async presignGet(input: { key: string; expiresInSeconds: number; downloadFilename?: string }) {
    this.presignedGets.push(input);
    return `https://minio.test/${input.key}?sig=get`;
  }
  async head(key: string): Promise<ObjectHead | null> {
    const bytes = this.objects.get(key);
    return bytes ? { contentLength: bytes.length, contentType: undefined } : null;
  }
  async get(key: string) {
    return this.objects.get(key) ?? null;
  }
  async getRange(key: string, start: number, end: number) {
    return this.objects.get(key)?.subarray(start, end + 1) ?? null;
  }
  async delete(key: string) {
    if (this.failDeletes) throw new Error("storage down");
    this.deleted.push(key);
    this.objects.delete(key);
  }
}

/** In-memory model of the message + attachment tables and their TX rules. */
class World {
  audits: AuditWriteInput[] = [];
  members = new Set([MEMBER, CLIENT, OTHER]);
  roles: Record<string, OrgRole> = { [ADMIN]: "admin", [MEMBER]: "member", [CLIENT]: "client", [OTHER]: "member" };
  topics = new Map<string, DiscussionRecord>();
  participants = new Set<string>();
  messages: DiscussionMessageRecord[] = [];
  attachments: DiscussionAttachmentRecord[] = [];
  listForMessagesCalls = 0;
  private seq = 0;

  constructor() {
    this.topics.set(TOPIC, this.topic(TOPIC));
    this.topics.set(OTHER_TOPIC, this.topic(OTHER_TOPIC));
  }

  topic(id: string, patch: Partial<DiscussionRecord> = {}): DiscussionRecord {
    return {
      id,
      orgId: ORG,
      projectId: PROJECT,
      title: "Topic",
      visibility: "public",
      categoryId: null,
      createdByUserId: MEMBER,
      archivedAt: null,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      messageCount: 0,
      participantCount: 0,
      createdBy: null,
      category: null,
      ...patch,
    };
  }

  nextId(prefix: string) {
    this.seq += 1;
    return `00000000-0000-4000-8000-${prefix}${String(this.seq).padStart(12 - prefix.length, "0")}`;
  }

  countOn(messageId: string) {
    return this.attachments.filter((a) => a.messageId === messageId).length;
  }

  repo(): DiscussionsRepository {
    const w = this;
    const partial: Partial<DiscussionsRepository> = {
      async findProject(orgId, projectId) {
        return orgId === ORG && projectId === PROJECT ? { id: PROJECT, orgId: ORG, name: "P" } : null;
      },
      async findProjectMember(_orgId, _projectId, userId) {
        return w.members.has(userId) ? { userId, role: w.roles[userId]! } : null;
      },
      async findMentionableUsers() {
        return [];
      },
      async findNotifiableSubscribers() {
        return [];
      },
      async listEligibleParticipantIds() {
        return [...w.participants];
      },
      async listActiveAdminManagerIds() {
        return [ADMIN];
      },
      async findDiscussion(orgId, projectId, id) {
        const t = w.topics.get(id);
        return t && orgId === ORG && projectId === PROJECT ? t : null;
      },
      async isParticipant(_orgId, _discussionId, userId) {
        return w.participants.has(userId);
      },
      async findMessage(orgId, discussionId, messageId) {
        return w.messages.find((m) => m.id === messageId && m.discussionId === discussionId && orgId === ORG) ?? null;
      },
      async listMessages(input) {
        return w.messages
          .filter((m) => m.discussionId === input.discussionId && m.parentMessageId === input.parentMessageId)
          .reverse()
          .slice(0, input.limit);
      },
      async countReplies(_orgId, _discussionId, ids) {
        const map = new Map<string, number>();
        for (const m of w.messages) {
          if (m.parentMessageId && ids.includes(m.parentMessageId)) {
            map.set(m.parentMessageId, (map.get(m.parentMessageId) ?? 0) + 1);
          }
        }
        return map;
      },
      async listReactionCounts() {
        return [];
      },
      async createMessage(input) {
        const id = w.nextId("e");
        const ids = [...new Set(input.attachmentIds ?? [])];
        const owned = w.attachments.filter(
          (a) =>
            ids.includes(a.id) &&
            a.discussionId === input.discussionId &&
            a.uploadedByUserId === input.authorId &&
            a.messageId === null,
        );
        if (owned.length !== ids.length) throw new DiscussionAttachmentLinkError();
        if (input.body.trim() === "" && ids.length === 0) throw new DiscussionMessageEmptyError();
        for (const a of owned) a.messageId = id;
        const row: DiscussionMessageRecord = {
          id,
          orgId: input.orgId,
          discussionId: input.discussionId,
          parentMessageId: input.parentMessageId ?? null,
          authorId: input.authorId,
          body: input.body,
          createdAt: NOW,
          updatedAt: NOW,
          author: { id: input.authorId, name: "U" },
        };
        w.messages.push(row);
        if (input.audit) w.audits.push({ ...input.audit, resourceId: id });
        return row;
      },
      async updateMessage(input) {
        const msg = w.messages.find((m) => m.id === input.messageId);
        if (!msg) return null;
        const snapshot = w.attachments.map((a) => ({ ...a }));
        const rollback = (error: Error) => {
          w.attachments = snapshot;
          throw error;
        };
        const removeIds = [...new Set(input.removeAttachmentIds ?? [])];
        const addIds = [...new Set(input.addAttachmentIds ?? [])];
        const removable = w.attachments.filter((a) => removeIds.includes(a.id) && a.messageId === msg.id);
        if (removable.length !== removeIds.length) rollback(new DiscussionAttachmentLinkError());
        w.attachments = w.attachments.filter((a) => !removeIds.includes(a.id));
        const addable = w.attachments.filter(
          (a) =>
            addIds.includes(a.id) &&
            a.discussionId === input.discussionId &&
            a.uploadedByUserId === input.attachmentOwnerId &&
            a.messageId === null,
        );
        if (addable.length !== addIds.length) rollback(new DiscussionAttachmentLinkError());
        for (const a of addable) a.messageId = msg.id;
        const remaining = w.countOn(msg.id);
        if (remaining > MAX_ATTACHMENTS_PER_MESSAGE) rollback(new DiscussionAttachmentLimitError());
        if (input.body.trim() === "" && remaining === 0) rollback(new DiscussionMessageEmptyError());
        msg.body = input.body;
        if (input.audit) w.audits.push(input.audit);
        return msg;
      },
      async deleteMessage(_orgId, _discussionId, messageId, audit) {
        const doomed = new Set(
          w.messages.filter((m) => m.id === messageId || m.parentMessageId === messageId).map((m) => m.id),
        );
        if (doomed.size === 0) return false;
        w.messages = w.messages.filter((m) => !doomed.has(m.id));
        w.attachments = w.attachments.filter((a) => !a.messageId || !doomed.has(a.messageId));
        if (audit) w.audits.push(audit);
        return true;
      },
    };
    return partial as DiscussionsRepository;
  }

  attachmentRepo(): DiscussionAttachmentsRepository {
    const w = this;
    return {
      async findAttachment(orgId, discussionId, id) {
        return w.attachments.find((a) => a.id === id && a.discussionId === discussionId && orgId === ORG) ?? null;
      },
      async createAttachment(input) {
        const row: DiscussionAttachmentRecord = {
          id: input.id,
          orgId: input.orgId,
          projectId: input.projectId,
          discussionId: input.discussionId,
          messageId: null,
          uploadedByUserId: input.uploadedByUserId,
          r2Key: input.r2Key,
          originalFilename: input.originalFilename,
          contentType: input.contentType,
          byteSize: input.byteSize,
          version: 1,
          approvalStatus: "pending",
          proofRootId: null,
          createdAt: NOW,
          updatedAt: NOW,
        };
        w.attachments.push(row);
        w.audits.push(input.audit);
        return row;
      },
      async listForMessages(_orgId, discussionId, ids) {
        w.listForMessagesCalls += 1;
        return w.attachments.filter((a) => a.discussionId === discussionId && a.messageId && ids.includes(a.messageId));
      },
      async listLinkedByIds(_orgId, discussionId, ids) {
        return w.attachments.filter((a) => a.discussionId === discussionId && a.messageId && ids.includes(a.id));
      },
      async listForMessageTree(_orgId, discussionId, messageId) {
        const tree = new Set(
          w.messages.filter((m) => m.id === messageId || m.parentMessageId === messageId).map((m) => m.id),
        );
        return w.attachments.filter((a) => a.discussionId === discussionId && a.messageId && tree.has(a.messageId));
      },
      async deleteAttachment(input) {
        const row = w.attachments.find(
          (a) => a.id === input.attachmentId && a.discussionId === input.discussionId && a.messageId === input.expectedMessageId,
        );
        if (!row) return false;
        if (row.messageId) {
          const msg = w.messages.find((m) => m.id === row.messageId);
          if ((msg?.body ?? "").trim() === "" && w.countOn(row.messageId) <= 1) {
            throw new DiscussionMessageEmptyError();
          }
        }
        w.attachments = w.attachments.filter((a) => a !== row);
        w.audits.push(input.audit);
        return true;
      },
      async deleteAttachmentFamily(_orgId, discussionId, attachmentId, audit) {
        const row = w.attachments.find((a) => a.id === attachmentId && a.discussionId === discussionId);
        if (!row) return null;
        const root = row.proofRootId ?? row.id;
        const family = w.attachments.filter((a) => a.id === root || a.proofRootId === root);
        w.attachments = w.attachments.filter((a) => !family.includes(a));
        w.audits.push(audit);
        return { r2Keys: family.map((a) => a.r2Key) };
      },
    };
  }
}

function setup() {
  const world = new World();
  const store = new FakeStore();
  const storageFailures: string[] = [];
  let ids = 0;
  const service = new DiscussionsService(
    world.repo(),
    noopDiscussionEventPublisher,
    { now: () => NOW },
    undefined,
    {
      repo: world.attachmentRepo(),
      store,
      ids: { uuid: () => `00000000-0000-4000-8000-a${String(++ids).padStart(11, "0")}` },
      config: { r2PresignPutExpiresIn: "15m", r2PresignGetExpiresIn: "5m" },
      onStorageDeleteFailed: (meta) => storageFailures.push(meta.attachmentId),
    },
  );
  return { world, store, service, storageFailures };
}

async function expectCode(promise: Promise<unknown>, code: string, status?: number) {
  await expect(promise).rejects.toMatchObject({ code, ...(status ? { statusCode: status } : {}) });
}

/** initiate -> simulated browser PUT -> complete. */
async function upload(
  ctx: ReturnType<typeof setup>,
  who: Actor,
  opts: { topic?: string; bytes?: Buffer; contentType?: string; filename?: string } = {},
) {
  const topic = opts.topic ?? TOPIC;
  const bytes = opts.bytes ?? PNG;
  const contentType = opts.contentType ?? "image/png";
  const filename = opts.filename ?? "shot.png";
  const started = await ctx.service.initiateAttachmentUpload(who, topic, {
    filename,
    contentType,
    byteSize: bytes.length,
  });
  ctx.store.objects.set(ctx.store.presignedPutKeys.at(-1)!, bytes);
  return ctx.service.completeAttachmentUpload(who, topic, {
    attachmentId: started.attachmentId,
    filename,
    contentType,
    byteSize: bytes.length,
  });
}

describe("discussion attachments - upload", () => {
  it("initiate returns id, URL, headers and expiry but never the storage key", async () => {
    const ctx = setup();
    const res = await ctx.service.initiateAttachmentUpload(actor(MEMBER, "member"), TOPIC, {
      filename: "../My Shot!.png",
      contentType: "image/png",
      byteSize: 64,
    });
    expect(Object.keys(res).sort()).toEqual(["attachmentId", "expiresAt", "requiredHeaders", "uploadUrl"]);
    expect(res.requiredHeaders).toEqual({ "Content-Type": "image/png", "Content-Length": "64" });
    expect(res.expiresAt).toBe("2026-10-01T12:15:00.000Z");
    expect(ctx.store.presignedPutKeys[0]).toBe(
      `orgs/${ORG}/projects/${PROJECT}/discussions/${TOPIC}/attachments/${res.attachmentId}/My_Shot_.png`,
    );
  });

  it("applies posting gates: private non-participant 404, archived/trashed 409, client allowed", async () => {
    const ctx = setup();
    const input = { filename: "a.png", contentType: "image/png", byteSize: 10 };
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { visibility: "private" }));
    await expectCode(ctx.service.initiateAttachmentUpload(actor(MEMBER, "member"), TOPIC, input), ErrorCode.DISCUSSION_NOT_FOUND, 404);
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { archivedAt: NOW }));
    await expectCode(ctx.service.initiateAttachmentUpload(actor(MEMBER, "member"), TOPIC, input), ErrorCode.DISCUSSION_ARCHIVED, 409);
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { deletedAt: NOW }));
    await expectCode(ctx.service.initiateAttachmentUpload(actor(ADMIN, "admin"), TOPIC, input), ErrorCode.DISCUSSION_TRASHED, 409);
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC));
    await expect(ctx.service.initiateAttachmentUpload(actor(CLIENT, "client"), TOPIC, input)).resolves.toBeTruthy();
  });

  it("rejects disallowed type and oversize declarations", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    await expectCode(
      ctx.service.initiateAttachmentUpload(who, TOPIC, { filename: "a.svg", contentType: "image/svg+xml", byteSize: 10 }),
      ErrorCode.ATTACHMENT_INVALID_TYPE,
      400,
    );
    await expectCode(
      ctx.service.initiateAttachmentUpload(who, TOPIC, { filename: "a.png", contentType: "image/png", byteSize: 25 * 1024 * 1024 + 1 }),
      ErrorCode.ATTACHMENT_TOO_LARGE,
      400,
    );
  });

  it("complete verifies existence, size and magic bytes", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const started = await ctx.service.initiateAttachmentUpload(who, TOPIC, { filename: "a.png", contentType: "image/png", byteSize: PNG.length });
    const complete = { attachmentId: started.attachmentId, filename: "a.png", contentType: "image/png", byteSize: PNG.length };
    await expectCode(ctx.service.completeAttachmentUpload(who, TOPIC, complete), ErrorCode.ATTACHMENT_UPLOAD_INCOMPLETE, 400);
    const key = ctx.store.presignedPutKeys[0]!;
    ctx.store.objects.set(key, Buffer.concat([PNG, Buffer.alloc(1)]));
    await expectCode(ctx.service.completeAttachmentUpload(who, TOPIC, complete), ErrorCode.ATTACHMENT_TYPE_MISMATCH, 400);
    ctx.store.objects.set(key, PDF);
    await expectCode(ctx.service.completeAttachmentUpload(who, TOPIC, complete), ErrorCode.ATTACHMENT_TYPE_MISMATCH, 400);
    expect(ctx.world.attachments).toHaveLength(0);
    ctx.store.objects.set(key, PNG);
    const row = await ctx.service.completeAttachmentUpload(who, TOPIC, complete);
    expect(row).toMatchObject({ id: started.attachmentId, messageId: null, uploadedByUserId: MEMBER });
    expect(JSON.stringify(row)).not.toContain("orgs/");
    expect(ctx.world.audits.at(-1)).toMatchObject({ action: AuditAction.DISCUSSION_ATTACHMENT_CREATED, resourceId: started.attachmentId });
  });

  it("complete is idempotent for the uploader and hidden from everyone else", async () => {
    const ctx = setup();
    const row = await upload(ctx, actor(MEMBER, "member"));
    const again = { attachmentId: row.id, filename: "shot.png", contentType: "image/png", byteSize: PNG.length };
    await expect(ctx.service.completeAttachmentUpload(actor(MEMBER, "member"), TOPIC, again)).resolves.toMatchObject({ id: row.id });
    await expectCode(ctx.service.completeAttachmentUpload(actor(OTHER, "member"), TOPIC, again), ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, 404);
    expect(ctx.world.attachments).toHaveLength(1);
  });
});

describe("discussion attachments - linking", () => {
  it("allows an attachment-only top-level message and a reply with files", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const a = await upload(ctx, who);
    const msg = await ctx.service.createMessage(who, TOPIC, { body: "", attachmentIds: [a.id] });
    expect(msg.body).toBe("");
    expect(msg.attachments.map((x) => x.id)).toEqual([a.id]);
    expect(ctx.world.audits.find((x) => x.action === AuditAction.DISCUSSION_MESSAGE_CREATED)?.metadata).toMatchObject({ attachmentCount: 1 });

    const b = await upload(ctx, actor(CLIENT, "client"), { bytes: PDF, contentType: "application/pdf", filename: "spec.pdf" });
    const reply = await ctx.service.createReply(actor(CLIENT, "client"), TOPIC, msg.id, { body: "", attachmentIds: [b.id] });
    expect(reply.parentMessageId).toBe(msg.id);
    const replies = await ctx.service.listReplies(who, TOPIC, msg.id, { limit: 50 });
    expect(replies.messages[0]!.attachments).toMatchObject([{ id: b.id, contentType: "application/pdf" }]);
  });

  it("refuses another user's draft, an already-linked file and a draft from another topic", async () => {
    const ctx = setup();
    const member = actor(MEMBER, "member");
    const other = actor(OTHER, "member");
    const othersDraft = await upload(ctx, other);
    await expectCode(ctx.service.createMessage(member, TOPIC, { body: "x", attachmentIds: [othersDraft.id] }), ErrorCode.DISCUSSION_ATTACHMENT_INVALID, 400);
    const mine = await upload(ctx, member);
    await ctx.service.createMessage(member, TOPIC, { body: "x", attachmentIds: [mine.id] });
    await expectCode(ctx.service.createMessage(member, TOPIC, { body: "y", attachmentIds: [mine.id] }), ErrorCode.DISCUSSION_ATTACHMENT_INVALID, 400);
    const elsewhere = await upload(ctx, member, { topic: OTHER_TOPIC });
    await expectCode(ctx.service.createMessage(member, TOPIC, { body: "z", attachmentIds: [elsewhere.id] }), ErrorCode.DISCUSSION_ATTACHMENT_INVALID, 400);
    expect(ctx.world.attachments.find((a) => a.id === othersDraft.id)?.messageId).toBeNull();
  });

  it("lists attachments with one batched query per page and never exposes drafts or keys", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    for (let i = 0; i < 3; i += 1) {
      const a = await upload(ctx, who);
      await ctx.service.createMessage(who, TOPIC, { body: `m${i}`, attachmentIds: [a.id] });
    }
    await upload(ctx, who);
    ctx.world.listForMessagesCalls = 0;
    const page = await ctx.service.listMessages(actor(OTHER, "member"), TOPIC, { limit: 50 });
    expect(ctx.world.listForMessagesCalls).toBe(1);
    expect(page.messages.flatMap((m) => m.attachments)).toHaveLength(3);
    const json = JSON.stringify(page);
    expect(json).not.toContain("r2Key");
    expect(json).not.toContain("orgs/");
  });
});

describe("discussion attachments - edit", () => {
  it("lets the author add and remove files; removed objects are deleted from storage", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const a = await upload(ctx, who);
    const msg = await ctx.service.createMessage(who, TOPIC, { body: "hi", attachmentIds: [a.id] });
    const b = await upload(ctx, who);
    const edited = await ctx.service.patchMessage(who, TOPIC, msg.id, {
      body: "hi",
      addAttachmentIds: [b.id],
      removeAttachmentIds: [a.id],
    });
    expect(edited.attachments.map((x) => x.id)).toEqual([b.id]);
    expect(ctx.store.deleted).toHaveLength(1);
    expect(ctx.store.deleted[0]).toContain(a.id);
  });

  it("forbids a moderator from changing someone else's files but allows a text edit", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const a = await upload(ctx, who);
    const msg = await ctx.service.createMessage(who, TOPIC, { body: "hi", attachmentIds: [a.id] });
    await expectCode(
      ctx.service.patchMessage(actor(ADMIN, "admin"), TOPIC, msg.id, { body: "hi", removeAttachmentIds: [a.id] }),
      ErrorCode.AUTH_FORBIDDEN,
      403,
    );
    await expect(ctx.service.patchMessage(actor(ADMIN, "admin"), TOPIC, msg.id, { body: "moderated" })).resolves.toMatchObject({ body: "moderated" });
  });

  it("rejects removing the last file of a message with no text", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const a = await upload(ctx, who);
    const msg = await ctx.service.createMessage(who, TOPIC, { body: "", attachmentIds: [a.id] });
    await expectCode(
      ctx.service.patchMessage(who, TOPIC, msg.id, { body: "", removeAttachmentIds: [a.id] }),
      ErrorCode.DISCUSSION_MESSAGE_EMPTY,
      409,
    );
    expect(ctx.world.attachments).toHaveLength(1);
    expect(ctx.store.deleted).toHaveLength(0);
  });

  it("caps a message at ten files", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const first: string[] = [];
    for (let i = 0; i < MAX_ATTACHMENTS_PER_MESSAGE; i += 1) first.push((await upload(ctx, who)).id);
    const msg = await ctx.service.createMessage(who, TOPIC, { body: "", attachmentIds: first });
    const extra = await upload(ctx, who);
    await expectCode(
      ctx.service.patchMessage(who, TOPIC, msg.id, { body: "", addAttachmentIds: [extra.id] }),
      ErrorCode.DISCUSSION_ATTACHMENT_LIMIT,
      400,
    );
    expect(ctx.world.attachments.find((a) => a.id === extra.id)?.messageId).toBeNull();
  });
});

describe("discussion attachments - delete", () => {
  it("drafts: uploader only; others get 404", async () => {
    const ctx = setup();
    const draft = await upload(ctx, actor(MEMBER, "member"));
    await expectCode(ctx.service.deleteAttachment(actor(OTHER, "member"), TOPIC, draft.id), ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, 404);
    await expectCode(ctx.service.deleteAttachment(actor(ADMIN, "admin"), TOPIC, draft.id), ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, 404);
    await expect(ctx.service.deleteAttachment(actor(MEMBER, "member"), TOPIC, draft.id)).resolves.toEqual({ id: draft.id });
    expect(ctx.store.deleted).toHaveLength(1);
  });

  it("posted: author (incl. client) or admin/manager; other members 403", async () => {
    const ctx = setup();
    const client = actor(CLIENT, "client");
    const ids = [(await upload(ctx, client)).id, (await upload(ctx, client)).id];
    await ctx.service.createMessage(client, TOPIC, { body: "files", attachmentIds: ids });
    await expectCode(ctx.service.deleteAttachment(actor(OTHER, "member"), TOPIC, ids[0]!), ErrorCode.AUTH_FORBIDDEN, 403);
    await expect(ctx.service.deleteAttachment(client, TOPIC, ids[0]!)).resolves.toEqual({ id: ids[0] });
    await expect(ctx.service.deleteAttachment(actor(ADMIN, "admin"), TOPIC, ids[1]!)).resolves.toEqual({ id: ids[1] });
    expect(ctx.world.audits.filter((a) => a.action === AuditAction.DISCUSSION_ATTACHMENT_DELETED)).toHaveLength(2);
  });

  it("refuses the last file of a text-less message, and blocks archived/trashed topics", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const a = await upload(ctx, who);
    await ctx.service.createMessage(who, TOPIC, { body: "", attachmentIds: [a.id] });
    await expectCode(ctx.service.deleteAttachment(who, TOPIC, a.id), ErrorCode.DISCUSSION_MESSAGE_EMPTY, 409);
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { archivedAt: NOW }));
    await expectCode(ctx.service.deleteAttachment(who, TOPIC, a.id), ErrorCode.DISCUSSION_ARCHIVED, 409);
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { deletedAt: NOW }));
    await expectCode(ctx.service.deleteAttachment(actor(ADMIN, "admin"), TOPIC, a.id), ErrorCode.DISCUSSION_TRASHED, 409);
  });

  it("deleting a parent removes its and its replies' objects; storage failure is logged, not fatal", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const a = await upload(ctx, who);
    const parent = await ctx.service.createMessage(who, TOPIC, { body: "p", attachmentIds: [a.id] });
    const b = await upload(ctx, actor(OTHER, "member"));
    await ctx.service.createReply(actor(OTHER, "member"), TOPIC, parent.id, { body: "", attachmentIds: [b.id] });
    await ctx.service.deleteMessage(who, TOPIC, parent.id);
    expect(ctx.store.deleted.sort()).toEqual(
      [a.id, b.id].map((id) => ctx.store.deleted.find((k) => k.includes(id))!).sort(),
    );
    expect(ctx.world.attachments).toHaveLength(0);
    expect(ctx.world.audits.at(-1)?.metadata).toMatchObject({ deletedReplyCount: 1, deletedAttachmentCount: 2 });

    const c = await upload(ctx, who);
    const m2 = await ctx.service.createMessage(who, TOPIC, { body: "q", attachmentIds: [c.id] });
    ctx.store.failDeletes = true;
    await expect(ctx.service.deleteMessage(who, TOPIC, m2.id)).resolves.toEqual({ id: m2.id });
    expect(ctx.storageFailures).toEqual([c.id]);
  });
});

describe("discussion attachments - read URLs", () => {
  it("batch URLs cover linked rows in this topic only", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const linked = await upload(ctx, who);
    await ctx.service.createMessage(who, TOPIC, { body: "x", attachmentIds: [linked.id] });
    const draft = await upload(ctx, who);
    const elsewhere = await upload(ctx, who, { topic: OTHER_TOPIC });
    await ctx.service.createMessage(who, OTHER_TOPIC, { body: "y", attachmentIds: [elsewhere.id] });
    const res = await ctx.service.attachmentUrls(actor(OTHER, "member"), TOPIC, [linked.id, draft.id, elsewhere.id]);
    expect(res.urls.map((u) => u.id)).toEqual([linked.id]);
    expect(res.urls[0]!.expiresAt).toBe("2026-10-01T12:05:00.000Z");
  });

  it("private topic: non-participant 404; trashed topic: member 404, admin can read", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const a = await upload(ctx, who);
    await ctx.service.createMessage(who, TOPIC, { body: "x", attachmentIds: [a.id] });
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { visibility: "private" }));
    ctx.world.participants.add(MEMBER);
    await expectCode(ctx.service.downloadAttachment(actor(OTHER, "member"), TOPIC, a.id), ErrorCode.DISCUSSION_NOT_FOUND, 404);
    await expectCode(ctx.service.attachmentUrls(actor(OTHER, "member"), TOPIC, [a.id]), ErrorCode.DISCUSSION_NOT_FOUND, 404);
    await expect(ctx.service.downloadAttachment(who, TOPIC, a.id)).resolves.toMatchObject({ id: a.id });
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { deletedAt: NOW }));
    await expectCode(ctx.service.downloadAttachment(who, TOPIC, a.id), ErrorCode.DISCUSSION_NOT_FOUND, 404);
    await expect(ctx.service.downloadAttachment(actor(ADMIN, "admin"), TOPIC, a.id)).resolves.toMatchObject({ id: a.id });
  });

  it("drafts have no download URL", async () => {
    const ctx = setup();
    const draft = await upload(ctx, actor(MEMBER, "member"));
    await expectCode(ctx.service.downloadAttachment(actor(MEMBER, "member"), TOPIC, draft.id), ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND, 404);
    await expectCode(
      ctx.service.downloadAttachment(actor(MEMBER, "member"), TOPIC, draft.id, { disposition: "attachment" }),
      ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND,
      404,
    );
    expect(ctx.store.presignedGets).toEqual([]);
  });

  it("inline (default) presigns without a filename; attachment presigns the stored original filename", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const a = await upload(ctx, who, { bytes: PDF, contentType: "application/pdf", filename: "Q3 report (final).pdf" });
    await ctx.service.createMessage(who, TOPIC, { body: "x", attachmentIds: [a.id] });
    await ctx.service.downloadAttachment(actor(CLIENT, "client"), TOPIC, a.id);
    await ctx.service.downloadAttachment(actor(CLIENT, "client"), TOPIC, a.id, { disposition: "inline" });
    const saved = await ctx.service.downloadAttachment(actor(CLIENT, "client"), TOPIC, a.id, { disposition: "attachment" });
    expect(Object.keys(saved).sort()).toEqual(["downloadUrl", "expiresAt", "id"]);
    const [plain, inline, download] = ctx.store.presignedGets;
    expect(plain).not.toHaveProperty("downloadFilename");
    expect(inline).not.toHaveProperty("downloadFilename");
    expect(download!.downloadFilename).toBe(a.originalFilename);
    expect(download!.key).toBe(plain!.key);
    expect(download!.expiresInSeconds).toBe(300);
  });

  it("attachment disposition keeps the read gates (private 404, trashed member 404, archived readable)", async () => {
    const ctx = setup();
    const who = actor(MEMBER, "member");
    const a = await upload(ctx, who);
    await ctx.service.createMessage(who, TOPIC, { body: "x", attachmentIds: [a.id] });
    const opts = { disposition: "attachment" as const };
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { archivedAt: NOW }));
    await expect(ctx.service.downloadAttachment(actor(CLIENT, "client"), TOPIC, a.id, opts)).resolves.toMatchObject({ id: a.id });
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { visibility: "private" }));
    ctx.world.participants.add(MEMBER);
    await expectCode(ctx.service.downloadAttachment(actor(OTHER, "member"), TOPIC, a.id, opts), ErrorCode.DISCUSSION_NOT_FOUND, 404);
    ctx.world.topics.set(TOPIC, ctx.world.topic(TOPIC, { deletedAt: NOW }));
    await expectCode(ctx.service.downloadAttachment(who, TOPIC, a.id, opts), ErrorCode.DISCUSSION_NOT_FOUND, 404);
    await expect(ctx.service.downloadAttachment(actor(ADMIN, "admin"), TOPIC, a.id, opts)).resolves.toMatchObject({ id: a.id });
    expect(ctx.store.presignedGets.filter((g) => g.downloadFilename).length).toBe(2);
  });
});

describe("discussion attachments - schemas", () => {
  const id = "00000000-0000-4000-8000-000000000999";
  it("body may be empty only with attachments; at most ten ids", () => {
    expect(createMessageBodySchema.safeParse({ body: "" }).success).toBe(false);
    expect(createMessageBodySchema.safeParse({ body: "  " }).success).toBe(false);
    expect(createMessageBodySchema.safeParse({ attachmentIds: [id] }).success).toBe(true);
    const eleven = Array.from({ length: 11 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(createMessageBodySchema.safeParse({ body: "x", attachmentIds: eleven }).success).toBe(false);
    expect(patchMessageBodySchema.safeParse({ body: "", removeAttachmentIds: [id] }).success).toBe(true);
  });

  it("url batch accepts 1..50 uuids", () => {
    expect(attachmentUrlsQuerySchema.safeParse({ ids: `${id},${id}` }).data?.ids).toEqual([id]);
    expect(attachmentUrlsQuerySchema.safeParse({ ids: "nope" }).success).toBe(false);
    const many = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`).join(",");
    expect(attachmentUrlsQuerySchema.safeParse({ ids: many }).success).toBe(false);
  });

  it("download query accepts only inline|attachment and no other parameters", () => {
    expect(attachmentDownloadQuerySchema.safeParse({}).data).toEqual({});
    expect(attachmentDownloadQuerySchema.safeParse({ disposition: "inline" }).success).toBe(true);
    expect(attachmentDownloadQuerySchema.safeParse({ disposition: "attachment" }).success).toBe(true);
    expect(attachmentDownloadQuerySchema.safeParse({ disposition: "Attachment" }).success).toBe(false);
    expect(attachmentDownloadQuerySchema.safeParse({ disposition: "attachment; filename=x" }).success).toBe(false);
    expect(attachmentDownloadQuerySchema.safeParse({ filename: "evil.exe" }).success).toBe(false);
  });
});

describe("attachment Content-Disposition header", () => {
  it("quotes a safe ASCII name and adds the RFC 5987 form", () => {
    expect(attachmentContentDisposition("Q3_report_final_.pdf")).toBe(
      `attachment; filename="Q3_report_final_.pdf"; filename*=UTF-8''Q3_report_final_.pdf`,
    );
  });

  it("strips quotes, backslashes and control characters so the header cannot be split", () => {
    const value = attachmentContentDisposition('a"b\\c\r\nX-Evil: 1.png');
    expect(value).not.toMatch(/[\r\n]/);
    expect(value).toContain(`filename="a_b_cX-Evil: 1.png"`);
    expect(value).toContain("filename*=UTF-8''a%22b%5CcX-Evil%3A%201.png");
  });

  it("keeps non-ASCII names in filename* with an ASCII fallback", () => {
    const value = attachmentContentDisposition("Résumé ü.pdf");
    expect(value).toContain(`filename="Resume u.pdf"`);
    expect(value).toContain("filename*=UTF-8''R%C3%A9sum%C3%A9%20%C3%BC.pdf");
    expect(attachmentContentDisposition("报告")).toContain(`filename="download"`);
  });
});
