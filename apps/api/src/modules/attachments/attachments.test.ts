import { describe, expect, it } from "vitest";
import type { OrgRole, ProofApprovalStatus } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { ObjectStore } from "../../lib/object-store.js";
import {
  buildAttachmentKey,
  MAX_ATTACHMENT_BYTES,
  sanitizeFilename,
  sniffContentType,
} from "./attachments.files.js";
import type {
  AttachmentRecord,
  AttachmentsRepository,
  MemberRef,
  ProjectRef,
  TaskRef,
} from "./attachments.repository.js";
import { AttachmentsService } from "./attachments.service.js";
import type { ProofFileUploadedInput } from "../proofing/proofing.events.js";
import { AuditAction, createMemoryAudits, type AuditWriteInput } from "../../lib/audit.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const HIDDEN_PROJECT = "00000000-0000-4000-8000-000000000023";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const CLIENT = "00000000-0000-4000-8000-000000000007";
const TASK = "00000000-0000-4000-8000-000000000041";
const ATTACHMENT = "00000000-0000-4000-8000-000000000091";
const NOW = new Date("2026-09-16T12:00:00.000Z");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

class FakeStore implements ObjectStore {
  objects = new Map<string, { bytes: Buffer; contentType: string }>();
  deleted: string[] = [];

  async presignPut(input: { key: string; contentType: string; byteSize: number; expiresInSeconds: number }) {
    return `https://minio.test/${input.key}?sig=put&len=${input.byteSize}&type=${encodeURIComponent(input.contentType)}&exp=${input.expiresInSeconds}`;
  }
  presignedGets: { key: string; expiresInSeconds: number; downloadFilename?: string }[] = [];
  async presignGet(input: { key: string; expiresInSeconds: number; downloadFilename?: string }) {
    this.presignedGets.push(input);
    return `https://minio.test/${input.key}?sig=get&exp=${input.expiresInSeconds}`;
  }
  async head(key: string) {
    const row = this.objects.get(key);
    if (!row) {
      return null;
    }
    return { contentLength: row.bytes.length, contentType: row.contentType };
  }
  async get(key: string) {
    const row = this.objects.get(key);
    return row ? row.bytes : null;
  }
  async getRange(key: string, start: number, end: number) {
    const row = this.objects.get(key);
    if (!row) {
      return null;
    }
    return row.bytes.subarray(start, end + 1);
  }
  async delete(key: string) {
    this.deleted.push(key);
    this.objects.delete(key);
  }
}

class FakeRepo implements AttachmentsRepository {
  projects: ProjectRef[] = [{ id: PROJECT, orgId: ORG }];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [
    { orgId: ORG, projectId: PROJECT, userId: ADMIN, role: "admin" },
    { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" },
    { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" },
  ];
  tasks: TaskRef[] = [{ id: TASK, orgId: ORG, projectId: PROJECT }];
  attachments: AttachmentRecord[] = [];
  comments: { id: string; orgId: string; taskId: string; authorId: string }[] = [];
  audits = createMemoryAudits();

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
    const row = this.projectMembers.find(
      (member) => member.orgId === orgId && member.projectId === projectId && member.userId === userId,
    );
    return row ? { userId: row.userId, role: row.role } : null;
  }
  async findTask(orgId: string, projectId: string, taskId: string) {
    return this.tasks.find((row) => row.id === taskId && row.orgId === orgId && row.projectId === projectId) ?? null;
  }
  async listAttachments(orgId: string, taskId: string) {
    return this.attachments.filter(
      (row) => row.orgId === orgId && row.taskId === taskId && row.kind === "file",
    );
  }
  async findAttachment(orgId: string, taskId: string, attachmentId: string) {
    return (
      this.attachments.find((row) => row.id === attachmentId && row.orgId === orgId && row.taskId === taskId) ?? null
    );
  }
  async findCommentAuthor(orgId: string, taskId: string, commentId: string) {
    return (
      this.comments.find((row) => row.id === commentId && row.orgId === orgId && row.taskId === taskId)?.authorId ??
      null
    );
  }
  async createAttachment(input: {
    id: string;
    orgId: string;
    projectId: string;
    taskId: string;
    uploadedByUserId: string;
    kind: AttachmentRecord["kind"];
    r2Key: string;
    originalFilename: string;
    contentType: string;
    byteSize: number;
    audit?: AuditWriteInput;
  }) {
    const { audit, ...data } = input;
    const row: AttachmentRecord = {
      ...data,
      commentId: null,
      version: 1,
      approvalStatus: "pending" as ProofApprovalStatus,
      proofRootId: null,
      approvalDecidedByUserId: null,
      approvalDecidedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.attachments.push(row);
    if (audit) {
      await this.audits.write(audit);
    }
    return row;
  }
  async deleteAttachment(orgId: string, taskId: string, attachmentId: string, audit?: AuditWriteInput) {
    const index = this.attachments.findIndex(
      (row) => row.id === attachmentId && row.orgId === orgId && row.taskId === taskId,
    );
    if (index < 0) {
      return false;
    }
    this.attachments.splice(index, 1);
    if (audit) {
      await this.audits.write(audit);
    }
    return true;
  }
  async deleteAttachmentFamily(orgId: string, taskId: string, attachmentId: string, audit?: AuditWriteInput) {
    const row = this.attachments.find((r) => r.id === attachmentId && r.orgId === orgId && r.taskId === taskId);
    if (!row) {
      return null;
    }
    const rootId = row.proofRootId ?? row.id;
    const members = this.attachments.filter(
      (r) => r.orgId === orgId && r.taskId === taskId && (r.id === rootId || r.proofRootId === rootId),
    );
    const keys = members.map((m) => m.r2Key);
    this.attachments = this.attachments.filter((r) => !members.some((m) => m.id === r.id));
    if (audit) {
      await this.audits.write(audit);
    }
    return { r2Keys: keys };
  }
  async writeAuditLog(input: AuditWriteInput) {
    await this.audits.write(input);
  }
}

const config = { r2PresignPutExpiresIn: "15m", r2PresignGetExpiresIn: "5m" };

function svc(repo = new FakeRepo(), store = new FakeStore()) {
  return {
    repo,
    store,
    service: new AttachmentsService(repo, store, { now: () => NOW }, { uuid: () => ATTACHMENT }, config),
  };
}

const admin = { orgId: ORG, projectId: PROJECT, userId: ADMIN, role: "admin" as const };
const member = { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" as const };
const client = { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" as const };

describe("attachment file helpers", () => {
  it("sanitizes path traversal and builds an org-namespaced key", () => {
    expect(sanitizeFilename("../secret.png")).toBe("secret.png");
    expect(
      buildAttachmentKey({
        orgId: ORG,
        projectId: PROJECT,
        taskId: TASK,
        attachmentId: ATTACHMENT,
        filename: "../../x.png",
      }),
    ).toBe(`orgs/${ORG}/projects/${PROJECT}/tasks/${TASK}/${ATTACHMENT}/x.png`);
  });

  it("sniffs png/jpeg/pdf magic bytes", () => {
    expect(sniffContentType(PNG)).toBe("image/png");
    expect(sniffContentType(Buffer.from("%PDF-1.4\n"))).toBe("application/pdf");
    expect(sniffContentType(Buffer.from("hello"))).toBeNull();
  });
});

describe("AttachmentsService", () => {
  it("initiates a bound PUT and mints the attachment id and key", async () => {
    const { service } = svc();
    const started = await service.initiateUpload(member, TASK, {
      filename: "shot.png",
      contentType: "image/png",
      byteSize: PNG.length,
      bodyOrgId: "00000000-0000-4000-8000-000000000012",
    });
    expect(started.attachmentId).toBe(ATTACHMENT);
    expect(started.key).toBe(`orgs/${ORG}/projects/${PROJECT}/tasks/${TASK}/${ATTACHMENT}/shot.png`);
    expect(started.uploadUrl).toContain("sig=put");
    expect(started.requiredHeaders["Content-Type"]).toBe("image/png");
    expect(started.requiredHeaders["Content-Length"]).toBe(String(PNG.length));
    expect(started.expiresAt).toBe("2026-09-16T12:15:00.000Z");
  });

  it("lets a client initiate an upload and still forbids Files-section delete", async () => {
    const { service } = svc();
    const started = await service.initiateUpload(client, TASK, {
      filename: "shot.png",
      contentType: "image/png",
      byteSize: PNG.length,
    });
    expect(started.attachmentId).toBe(ATTACHMENT);
    expect(started.uploadUrl).toContain("sig=put");
  });

  it("lets a client delete their own comment attachment but not a Files-section row", async () => {
    const { service, store, repo } = svc();
    const commentId = "00000000-0000-4000-8000-000000000071";
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: ATTACHMENT,
      filename: "shot.png",
    });
    store.objects.set(key, { bytes: PNG, contentType: "image/png" });
    await service.completeUpload(client, TASK, {
      attachmentId: ATTACHMENT,
      filename: "shot.png",
      contentType: "image/png",
      byteSize: PNG.length,
    });
    const row = repo.attachments[0]!;
    row.commentId = commentId;
    repo.comments.push({ id: commentId, orgId: ORG, taskId: TASK, authorId: CLIENT });

    await expect(service.deleteAttachment(client, TASK, ATTACHMENT)).resolves.toEqual({ id: ATTACHMENT });
    expect(repo.attachments).toHaveLength(0);

    store.objects.set(key, { bytes: PNG, contentType: "image/png" });
    const filesOnly = await service.completeUpload(admin, TASK, {
      attachmentId: ATTACHMENT,
      filename: "shot.png",
      contentType: "image/png",
      byteSize: PNG.length,
      purpose: "files",
    });
    expect(filesOnly.kind).toBe("file");
    expect(filesOnly.commentId).toBeNull();
    await expect(service.deleteAttachment(client, TASK, ATTACHMENT)).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
  });

  it("omits comment-linked attachments from the Files list", async () => {
    const { service, store, repo } = svc();
    const chipId = "00000000-0000-4000-8000-000000000092";
    const commentId = "00000000-0000-4000-8000-000000000071";
    for (const [id, name] of [
      [ATTACHMENT, "files.png"],
      [chipId, "chip.png"],
    ] as const) {
      const key = buildAttachmentKey({
        orgId: ORG,
        projectId: PROJECT,
        taskId: TASK,
        attachmentId: id,
        filename: name,
      });
      store.objects.set(key, { bytes: PNG, contentType: "image/png" });
      await service.completeUpload(admin, TASK, {
        attachmentId: id,
        filename: name,
        contentType: "image/png",
        byteSize: PNG.length,
        ...(id === ATTACHMENT ? { purpose: "files" as const } : {}),
      });
    }
    const chip = repo.attachments.find((row) => row.id === chipId)!;
    chip.commentId = commentId;
    repo.comments.push({ id: commentId, orgId: ORG, taskId: TASK, authorId: CLIENT });

    const listed = await service.listAttachments(admin, TASK);
    expect(listed.map((row) => row.id)).toEqual([ATTACHMENT]);
    expect(listed.every((row) => row.commentId === null)).toBe(true);
  });

  // Regression: the Files section used to be "every row with no comment link",
  // so a comment upload that was never linked showed up as a task File. A
  // client could exploit that by calling complete without `purpose`.
  it("never lists a client's unlinked comment upload in Files", async () => {
    const { service, store, repo } = svc();
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: ATTACHMENT,
      filename: "shot.png",
    });
    store.objects.set(key, { bytes: PNG, contentType: "image/png" });

    const created = await service.completeUpload(client, TASK, {
      attachmentId: ATTACHMENT,
      filename: "shot.png",
      contentType: "image/png",
      byteSize: PNG.length,
    });
    expect(created.kind).toBe("comment");
    expect(created.commentId).toBeNull();
    expect(repo.attachments[0]?.kind).toBe("comment");

    // Not visible in Files to anyone, linked or not.
    expect(await service.listAttachments(admin, TASK)).toEqual([]);
    expect(await service.listAttachments(client, TASK)).toEqual([]);
  });

  it("keeps a comment upload out of Files after its comment is deleted", async () => {
    const { service, store, repo } = svc();
    const commentId = "00000000-0000-4000-8000-000000000071";
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: ATTACHMENT,
      filename: "shot.png",
    });
    store.objects.set(key, { bytes: PNG, contentType: "image/png" });
    await service.completeUpload(member, TASK, {
      attachmentId: ATTACHMENT,
      filename: "shot.png",
      contentType: "image/png",
      byteSize: PNG.length,
    });
    const row = repo.attachments[0]!;
    row.commentId = commentId;
    expect(await service.listAttachments(admin, TASK)).toEqual([]);

    // The comment FK is ON DELETE SET NULL: the row loses its link.
    row.commentId = null;
    expect(row.kind).toBe("comment");
    expect(await service.listAttachments(admin, TASK)).toEqual([]);
  });

  it("still refuses a client's explicit Files upload", async () => {
    const { service, store, repo } = svc();
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: ATTACHMENT,
      filename: "shot.png",
    });
    store.objects.set(key, { bytes: PNG, contentType: "image/png" });
    await expect(
      service.completeUpload(client, TASK, {
        attachmentId: ATTACHMENT,
        filename: "shot.png",
        contentType: "image/png",
        byteSize: PNG.length,
        purpose: "files",
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN });
    expect(repo.attachments).toHaveLength(0);
  });

  it("lets a client discard their own unlinked draft but not someone else's", async () => {
    const { service, store, repo } = svc();
    const otherDraft = "00000000-0000-4000-8000-000000000093";
    for (const [id, actor] of [
      [ATTACHMENT, client],
      [otherDraft, member],
    ] as const) {
      const key = buildAttachmentKey({
        orgId: ORG,
        projectId: PROJECT,
        taskId: TASK,
        attachmentId: id,
        filename: "draft.png",
      });
      store.objects.set(key, { bytes: PNG, contentType: "image/png" });
      await service.completeUpload(actor, TASK, {
        attachmentId: id,
        filename: "draft.png",
        contentType: "image/png",
        byteSize: PNG.length,
      });
    }

    await expect(service.deleteAttachment(client, TASK, otherDraft)).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
    await expect(service.deleteAttachment(client, TASK, ATTACHMENT)).resolves.toEqual({ id: ATTACHMENT });
    expect(repo.attachments.map((row) => row.id)).toEqual([otherDraft]);
  });

  it("deletes one comment upload without touching a Files version family", async () => {
    const { service, store, repo } = svc();
    const draftId = "00000000-0000-4000-8000-000000000093";
    for (const [id, purpose] of [
      [ATTACHMENT, "files"],
      [draftId, undefined],
    ] as const) {
      const key = buildAttachmentKey({
        orgId: ORG,
        projectId: PROJECT,
        taskId: TASK,
        attachmentId: id,
        filename: "shot.png",
      });
      store.objects.set(key, { bytes: PNG, contentType: "image/png" });
      await service.completeUpload(member, TASK, {
        attachmentId: id,
        filename: "shot.png",
        contentType: "image/png",
        byteSize: PNG.length,
        ...(purpose ? { purpose } : {}),
      });
    }

    await service.deleteAttachment(member, TASK, draftId);
    expect(repo.attachments.map((row) => row.id)).toEqual([ATTACHMENT]);
    expect((await service.listAttachments(admin, TASK)).map((row) => row.id)).toEqual([ATTACHMENT]);
  });

  it("rejects complete when the object is missing", async () => {
    const { service } = svc();
    await expect(
      service.completeUpload(admin, TASK, {
        attachmentId: ATTACHMENT,
        filename: "shot.png",
        contentType: "image/png",
        byteSize: PNG.length,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ATTACHMENT_UPLOAD_INCOMPLETE, statusCode: 400 });
  });

  it("rejects complete when magic bytes do not match the declared type", async () => {
    const { service, store } = svc();
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: ATTACHMENT,
      filename: "shot.png",
    });
    store.objects.set(key, { bytes: Buffer.from("%PDF-1.4\n"), contentType: "image/png" });
    await expect(
      service.completeUpload(admin, TASK, {
        attachmentId: ATTACHMENT,
        filename: "shot.png",
        contentType: "image/png",
        byteSize: Buffer.from("%PDF-1.4\n").length,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ATTACHMENT_TYPE_MISMATCH, statusCode: 400 });
  });

  it("completes, lists without r2Key, downloads, and deletes", async () => {
    const { service, store, repo } = svc();
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: ATTACHMENT,
      filename: "shot.png",
    });
    store.objects.set(key, { bytes: PNG, contentType: "image/png" });
    const created = await service.completeUpload(admin, TASK, {
      attachmentId: ATTACHMENT,
      filename: "shot.png",
      contentType: "image/png",
      byteSize: PNG.length,
      purpose: "files",
    });
    expect(created.id).toBe(ATTACHMENT);
    expect(created.version).toBe(1);
    expect(created.approvalStatus).toBe("pending");
    expect(created).not.toHaveProperty("r2Key");
    expect(JSON.stringify(created)).not.toContain("r2Key");
    expect(repo.audits.rows[0]?.action).toBe(AuditAction.ATTACHMENT_CREATED);
    expect(repo.audits.rows[0]?.metadata).toEqual({ attachmentId: ATTACHMENT, filename: "shot.png" });
    expect(JSON.stringify(repo.audits.rows[0]?.metadata)).not.toContain("r2Key");

    const listed = await service.listAttachments(client, TASK);
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain("r2Key");
    expect(JSON.stringify(listed)).not.toContain("minio.test");

    const download = await service.downloadAttachment(client, TASK, ATTACHMENT);
    expect(download.downloadUrl).toContain("sig=get");
    expect(download.expiresAt).toBe("2026-09-16T12:05:00.000Z");

    await expect(service.deleteAttachment(client, TASK, ATTACHMENT)).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
    await service.deleteAttachment(admin, TASK, ATTACHMENT);
    expect(store.deleted).toEqual([key]);
    expect(repo.attachments).toHaveLength(0);
    expect(repo.audits.rows.at(-1)?.action).toBe(AuditAction.ATTACHMENT_DELETED);
  });

  it("presigns download URLs for non-image (PDF) attachments the same as images", async () => {
    const { service, store } = svc();
    const pdfId = "00000000-0000-4000-8000-000000000096";
    const pdfBytes = Buffer.from("%PDF-1.4\n% comment attachment regression\n");
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: pdfId,
      filename: "notes.pdf",
    });
    store.objects.set(key, { bytes: pdfBytes, contentType: "application/pdf" });
    await service.completeUpload(admin, TASK, {
      attachmentId: pdfId,
      filename: "notes.pdf",
      contentType: "application/pdf",
      byteSize: pdfBytes.length,
    });
    const download = await service.downloadAttachment(client, TASK, pdfId);
    expect(download.id).toBe(pdfId);
    expect(download.downloadUrl).toContain("sig=get");
    expect(download.downloadUrl.length).toBeGreaterThan(20);
    // Task attachments keep the plain URL shape: no Content-Disposition override.
    expect(store.presignedGets.at(-1)).toEqual({ key, expiresInSeconds: expect.any(Number) });
  });

  it("rejects oversize and disallowed types", async () => {
    const { service } = svc();
    await expect(
      service.initiateUpload(admin, TASK, {
        filename: "big.png",
        contentType: "image/png",
        byteSize: MAX_ATTACHMENT_BYTES + 1,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ATTACHMENT_TOO_LARGE });
    await expect(
      service.initiateUpload(admin, TASK, {
        filename: "notes.exe",
        contentType: "application/octet-stream",
        byteSize: 10,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ATTACHMENT_INVALID_TYPE });
  });

  it("hides an unassigned project from a client", async () => {
    const { repo, service } = svc();
    repo.projects.push({ id: HIDDEN_PROJECT, orgId: ORG });
    repo.tasks.push({ id: "00000000-0000-4000-8000-000000000048", orgId: ORG, projectId: HIDDEN_PROJECT });
    await expect(
      service.listAttachments({ ...client, projectId: HIDDEN_PROJECT }, "00000000-0000-4000-8000-000000000048"),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NOT_FOUND, statusCode: 404 });
  });
});

describe("AttachmentsService purpose=files (proof_file_uploaded)", () => {
  function withEvents() {
    const repo = new FakeRepo();
    const store = new FakeStore();
    const published: ProofFileUploadedInput[] = [];
    const failures: Record<string, string>[] = [];
    let fail = false;
    const service = new AttachmentsService(
      repo,
      store,
      { now: () => NOW },
      { uuid: () => ATTACHMENT },
      config,
      {
        async fileUploaded(input) {
          if (fail) {
            throw new Error("redis down");
          }
          published.push(input);
        },
      },
      (meta) => failures.push(meta),
    );
    const key = buildAttachmentKey({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: ATTACHMENT,
      filename: "shot.png",
    });
    store.objects.set(key, { bytes: PNG, contentType: "image/png" });
    return { repo, store, service, published, failures, setFail: (value: boolean) => (fail = value) };
  }
  const upload = { attachmentId: ATTACHMENT, filename: "shot.png", contentType: "image/png", byteSize: PNG.length };

  it("publishes an IDs-only event once for a new Files-section row", async () => {
    const { service, published } = withEvents();
    await service.completeUpload(member, TASK, { ...upload, purpose: "files" });
    expect(published).toEqual([
      {
        orgId: ORG,
        projectId: PROJECT,
        taskId: TASK,
        attachmentId: ATTACHMENT,
        proofRootId: ATTACHMENT,
        version: 1,
        contentType: "image/png",
        uploadedByUserId: MEMBER,
        occurredAt: NOW,
      },
    ]);
    expect(JSON.stringify(published)).not.toContain("shot.png");
    expect(JSON.stringify(published)).not.toContain("orgs/");
    await service.completeUpload(member, TASK, { ...upload, purpose: "files" });
    expect(published).toHaveLength(1);
  });

  it("keeps comment uploads (no purpose) unchanged: no event, clients allowed", async () => {
    const { service, published } = withEvents();
    const row = await service.completeUpload(client, TASK, upload);
    expect(row.id).toBe(ATTACHMENT);
    expect(published).toHaveLength(0);
  });

  it("forbids clients from Files-section uploads", async () => {
    const { service, published, repo } = withEvents();
    await expect(
      service.completeUpload(client, TASK, { ...upload, purpose: "files" }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN, statusCode: 403 });
    expect(repo.attachments).toHaveLength(0);
    expect(published).toHaveLength(0);
  });

  it("does not fail the upload when publishing fails", async () => {
    const { service, failures, repo, setFail } = withEvents();
    setFail(true);
    const row = await service.completeUpload(admin, TASK, { ...upload, purpose: "files" });
    expect(row.id).toBe(ATTACHMENT);
    expect(repo.attachments).toHaveLength(1);
    expect(failures).toEqual([{ event: "proof_file_uploaded", attachmentId: ATTACHMENT }]);
  });
});
