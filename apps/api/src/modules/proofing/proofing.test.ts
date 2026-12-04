import { describe, expect, it } from "vitest";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import { AuditAction, createMemoryAudits, type AuditWriteInput } from "../../lib/audit.js";
import type { ObjectHead, ObjectStore } from "../../lib/object-store.js";
import {
  buildProofAnnotationChangedEvent,
  buildProofFileUploadedEvent,
  type ProofAnnotationChangedInput,
  type ProofingEventPublisher,
} from "./proofing.events.js";
import { normalizeGeometry, round6 } from "./proofing.geometry.js";
import type {
  AnnotationGeometry,
  AnnotationPatch,
  AnnotationRecord,
  ProjectRef,
  ProofAttachmentRecord,
  ProofingRepository,
  TaskRef,
} from "./proofing.repository.js";
import { ProofingService } from "./proofing.service.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const OTHER_ORG = "00000000-0000-4000-8000-000000000012";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const HIDDEN_PROJECT = "00000000-0000-4000-8000-000000000023";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MANAGER = "00000000-0000-4000-8000-000000000004";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const MEMBER_2 = "00000000-0000-4000-8000-000000000005";
const CLIENT = "00000000-0000-4000-8000-000000000007";
const TASK = "00000000-0000-4000-8000-000000000041";
const IMAGE = "00000000-0000-4000-8000-000000000091";
const PDF = "00000000-0000-4000-8000-000000000092";
const CHIP = "00000000-0000-4000-8000-000000000093";
const NOW = new Date("2026-10-08T12:00:00.000Z");
const KEY = `orgs/${ORG}/projects/${PROJECT}/tasks/${TASK}/${IMAGE}/mock.png`;

const NAMES: Record<string, string> = {
  [ADMIN]: "Ada Admin",
  [MANAGER]: "Mia Manager",
  [MEMBER]: "Max Member",
  [MEMBER_2]: "Mo Member",
  [CLIENT]: "Cy Client",
};

function attachment(id: string, overrides: Partial<ProofAttachmentRecord> = {}): ProofAttachmentRecord {
  return {
    id,
    orgId: ORG,
    projectId: PROJECT,
    taskId: TASK,
    commentId: null,
    kind: "file",
    uploadedByUserId: MEMBER,
    r2Key: KEY,
    originalFilename: "mock.png",
    contentType: "image/png",
    byteSize: 100,
    version: 1,
    approvalStatus: "pending",
    proofRootId: null,
    approvalDecidedByUserId: null,
    approvalDecidedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

class FakeRepo implements ProofingRepository {
  projects: ProjectRef[] = [
    { id: PROJECT, orgId: ORG },
    { id: HIDDEN_PROJECT, orgId: ORG },
  ];
  members: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [
    { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" },
    { orgId: ORG, projectId: PROJECT, userId: MEMBER_2, role: "member" },
    { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" },
  ];
  tasks: TaskRef[] = [{ id: TASK, orgId: ORG, projectId: PROJECT }];
  attachments: ProofAttachmentRecord[] = [
    attachment(IMAGE),
    attachment(PDF, {
      contentType: "application/pdf",
      originalFilename: "spec.pdf",
      r2Key: `orgs/${ORG}/projects/${PROJECT}/tasks/${TASK}/${PDF}/spec.pdf`,
    }),
    attachment(CHIP, { commentId: "00000000-0000-4000-8000-000000000071", kind: "comment" }),
  ];
  annotations: AnnotationRecord[] = [];
  seq = new Map<string, number>();
  audits = createMemoryAudits();
  ids = 0;

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
    const row = this.members.find((m) => m.orgId === orgId && m.projectId === projectId && m.userId === userId);
    return row ? { userId: row.userId, role: row.role } : null;
  }
  async findTask(orgId: string, projectId: string, taskId: string) {
    return this.tasks.find((t) => t.id === taskId && t.orgId === orgId && t.projectId === projectId) ?? null;
  }
  async findAttachment(orgId: string, taskId: string, attachmentId: string) {
    return this.attachments.find((a) => a.id === attachmentId && a.orgId === orgId && a.taskId === taskId) ?? null;
  }
  async listVersionFamily(orgId: string, taskId: string, rootId: string) {
    return this.attachments
      .filter(
        (a) =>
          a.orgId === orgId &&
          a.taskId === taskId &&
          (a.id === rootId || a.proofRootId === rootId),
      )
      .sort((a, b) => a.version - b.version);
  }
  async createVersionRow(input: {
    id: string;
    orgId: string;
    projectId: string;
    taskId: string;
    proofRootId: string;
    uploadedByUserId: string;
    r2Key: string;
    originalFilename: string;
    contentType: string;
    byteSize: number;
    audit: AuditWriteInput;
  }) {
    const family = await this.listVersionFamily(input.orgId, input.taskId, input.proofRootId);
    const version = (family.at(-1)?.version ?? 0) + 1;
    const row = attachment(input.id, {
      proofRootId: input.proofRootId,
      version,
      uploadedByUserId: input.uploadedByUserId,
      r2Key: input.r2Key,
      originalFilename: input.originalFilename,
      contentType: input.contentType,
      byteSize: input.byteSize,
    });
    this.attachments.push(row);
    await this.audits.write(input.audit);
    return row;
  }
  async setApprovalDecision(input: {
    orgId: string;
    attachmentId: string;
    status: "approved" | "rejected";
    decidedByUserId: string;
    decidedAt: Date;
    audit: AuditWriteInput;
  }) {
    const row = this.attachments.find((a) => a.id === input.attachmentId && a.orgId === input.orgId);
    if (!row || row.approvalStatus !== "pending") {
      return null;
    }
    row.approvalStatus = input.status;
    row.approvalDecidedByUserId = input.decidedByUserId;
    row.approvalDecidedAt = input.decidedAt;
    await this.audits.write(input.audit);
    return row;
  }
  async countAnnotations(orgId: string, attachmentId: string) {
    return this.annotations.filter((a) => a.orgId === orgId && a.attachmentId === attachmentId).length;
  }
  async listAnnotations(orgId: string, attachmentId: string, page: { afterNumber: number; limit: number }) {
    return this.annotations
      .filter((a) => a.orgId === orgId && a.attachmentId === attachmentId && a.number > page.afterNumber)
      .sort((a, b) => a.number - b.number)
      .slice(0, page.limit);
  }
  async findAnnotation(orgId: string, attachmentId: string, annotationId: string) {
    return (
      this.annotations.find((a) => a.id === annotationId && a.orgId === orgId && a.attachmentId === attachmentId) ??
      null
    );
  }
  async createAnnotation(input: {
    orgId: string;
    projectId: string;
    taskId: string;
    attachmentId: string;
    authorId: string;
    body: string;
    geometry: AnnotationGeometry;
    audit: AuditWriteInput;
  }) {
    const number = (this.seq.get(input.attachmentId) ?? 0) + 1;
    this.seq.set(input.attachmentId, number);
    this.ids += 1;
    const row: AnnotationRecord = {
      id: `00000000-0000-4000-8000-0000000005${String(this.ids).padStart(2, "0")}`,
      orgId: input.orgId,
      projectId: input.projectId,
      taskId: input.taskId,
      attachmentId: input.attachmentId,
      number,
      ...input.geometry,
      body: input.body,
      author: { id: input.authorId, name: NAMES[input.authorId] ?? "?" },
      resolvedAt: null,
      resolvedBy: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.annotations.push(row);
    await this.audits.write({
      ...input.audit,
      resourceId: row.id,
      metadata: { ...(input.audit.metadata ?? {}), annotationId: row.id, number },
    });
    return row;
  }
  async updateAnnotation(input: {
    orgId: string;
    attachmentId: string;
    annotationId: string;
    patch: AnnotationPatch;
    audits: AuditWriteInput[];
  }) {
    const row = await this.findAnnotation(input.orgId, input.attachmentId, input.annotationId);
    if (!row) {
      return null;
    }
    if (input.patch.body !== undefined) {
      row.body = input.patch.body;
    }
    if (input.patch.resolved !== undefined) {
      row.resolvedAt = input.patch.resolved?.at ?? null;
      row.resolvedBy = input.patch.resolved
        ? { id: input.patch.resolved.byUserId, name: NAMES[input.patch.resolved.byUserId] ?? "?" }
        : null;
    }
    for (const audit of input.audits) {
      await this.audits.write(audit);
    }
    return row;
  }
  async deleteAnnotation(input: { orgId: string; attachmentId: string; annotationId: string; audit: AuditWriteInput }) {
    const index = this.annotations.findIndex(
      (a) => a.id === input.annotationId && a.orgId === input.orgId && a.attachmentId === input.attachmentId,
    );
    if (index < 0) {
      return false;
    }
    this.annotations.splice(index, 1);
    await this.audits.write(input.audit);
    return true;
  }
}

class FakeStore implements ObjectStore {
  gets: string[] = [];
  async presignPut() {
    return "https://minio.test/put";
  }
  async presignGet(input: { key: string; expiresInSeconds: number }) {
    this.gets.push(input.key);
    return `https://minio.test/${input.key}?sig=get&exp=${input.expiresInSeconds}`;
  }
  async head(): Promise<ObjectHead | null> {
    return null;
  }
  async get() {
    return null;
  }
  async getRange(): Promise<Buffer | null> {
    return null;
  }
  async delete() {}
}

class RecordingPublisher implements ProofingEventPublisher {
  changes: ProofAnnotationChangedInput[] = [];
  fail = false;
  async annotationChanged(input: ProofAnnotationChangedInput) {
    if (this.fail) {
      throw new Error("redis down");
    }
    this.changes.push(input);
  }
  async fileUploaded() {}
}

function setup() {
  const repo = new FakeRepo();
  const store = new FakeStore();
  const events = new RecordingPublisher();
  const failures: Record<string, string>[] = [];
  const service = new ProofingService(
    repo,
    store,
    { now: () => NOW },
    events,
    { r2PresignGetExpiresIn: "5m", r2PresignPutExpiresIn: "15m" },
    (meta) => failures.push(meta),
  );
  return { repo, store, events, failures, service };
}

const as = (userId: string, role: OrgRole, orgId = ORG, projectId = PROJECT) => ({ orgId, projectId, userId, role });
const admin = as(ADMIN, "admin");
const manager = as(MANAGER, "manager");
const member = as(MEMBER, "member");
const member2 = as(MEMBER_2, "member");
const client = as(CLIENT, "client");
const pin = { kind: "pin" as const, x: 0.25, y: 0.5, body: "Logo too small" };
const rect = { kind: "rect" as const, x: 0.1, y: 0.2, width: 0.3, height: 0.4, body: "Crop this area" };

describe("proofing geometry", () => {
  it("rounds to 6 decimals and zeroes pin size", () => {
    expect(round6(0.12345678)).toBe(0.123457);
    expect(normalizeGeometry({ kind: "pin", x: 0.12345678, y: 1 }, { maxPage: 1 })).toEqual({
      kind: "pin",
      page: 1,
      x: 0.123457,
      y: 1,
      width: 0,
      height: 0,
    });
  });

  it("accepts a rect touching the far edges", () => {
    expect(
      normalizeGeometry({ kind: "rect", x: 0.7, y: 0.6, width: 0.3, height: 0.4 }, { maxPage: 1 }),
    ).toMatchObject({ kind: "rect", width: 0.3, height: 0.4 });
  });

  it.each([
    ["x below 0", { kind: "pin" as const, x: -0.01, y: 0.5 }],
    ["y above 1", { kind: "pin" as const, x: 0.5, y: 1.01 }],
    ["pin with a size", { kind: "pin" as const, x: 0.5, y: 0.5, width: 0.1, height: 0 }],
    ["rect with no area", { kind: "rect" as const, x: 0.5, y: 0.5, width: 0, height: 0.2 }],
    ["rect off the right edge", { kind: "rect" as const, x: 0.8, y: 0.1, width: 0.3, height: 0.1 }],
    ["rect off the bottom edge", { kind: "rect" as const, x: 0.1, y: 0.8, width: 0.1, height: 0.3 }],
    ["page 2 on an image", { kind: "pin" as const, x: 0.5, y: 0.5, page: 2 }],
  ])("rejects %s", (_label, input) => {
    expect(normalizeGeometry(input, { maxPage: 1 })).toBeNull();
  });
});

describe("proofing events", () => {
  it("builds IDs-only v1 payloads", () => {
    const changed = buildProofAnnotationChangedEvent({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: IMAGE,
      annotationId: "a",
      change: "created",
      actorUserId: MEMBER,
      occurredAt: NOW,
    });
    expect(changed).toEqual({
      name: "proof_annotation_changed",
      version: 1,
      occurredAt: "2026-10-08T12:00:00.000Z",
      payload: {
        orgId: ORG,
        projectId: PROJECT,
        taskId: TASK,
        attachmentId: IMAGE,
        annotationId: "a",
        change: "created",
        actorUserId: MEMBER,
      },
    });
    const uploaded = buildProofFileUploadedEvent({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: IMAGE,
      proofRootId: IMAGE,
      version: 1,
      contentType: "image/png",
      uploadedByUserId: MEMBER,
      occurredAt: NOW,
    });
    expect(Object.keys(uploaded.payload).sort()).toEqual(
      ["attachmentId", "contentType", "orgId", "projectId", "proofRootId", "taskId", "uploadedByUserId", "version"],
    );
  });
});

describe("ProofingService.getProof", () => {
  it("returns metadata, a view URL, count and permissions without the storage key", async () => {
    const { service, store } = setup();
    const proof = await service.getProof(client, TASK, IMAGE);
    expect(proof.attachment).toMatchObject({ id: IMAGE, originalFilename: "mock.png", version: 1 });
    expect(proof.attachment).not.toHaveProperty("r2Key");
    expect(proof.attachment).not.toHaveProperty("orgId");
    expect(proof.proofRootId).toBe(IMAGE);
    expect(proof.isLatest).toBe(true);
    expect(proof.versions).toEqual([{ id: IMAGE, version: 1, approvalStatus: "pending", createdAt: NOW.toISOString() }]);
    expect(proof.permissions).toMatchObject({ canApprove: true, canUploadVersion: false });
    expect(proof.viewUrl.expiresAt).toBe("2026-10-08T12:05:00.000Z");
    expect(store.gets).toEqual([KEY]);
    expect(proof.annotationCount).toBe(0);
    expect(proof.permissions).toEqual({
      canAnnotate: true,
      canModerate: false,
      canResolveAny: false,
      canApprove: true,
      canUploadVersion: false,
    });
    expect((await service.getProof(manager, TASK, IMAGE)).permissions).toEqual({
      canAnnotate: true,
      canModerate: true,
      canResolveAny: true,
      canApprove: true,
      canUploadVersion: true,
    });
  });

  it("rejects an unlinked comment upload (draft) with PROOF_NOT_SUPPORTED", async () => {
    const { service, repo } = setup();
    const chip = repo.attachments.find((row) => row.id === CHIP)!;
    // Still a comment upload even with no comment link (draft, or its comment was deleted).
    chip.commentId = null;
    await expect(service.getProof(admin, TASK, CHIP)).rejects.toMatchObject({
      code: ErrorCode.PROOF_NOT_SUPPORTED,
    });
    await expect(service.createAnnotation(member, TASK, CHIP, pin)).rejects.toMatchObject({
      code: ErrorCode.PROOF_NOT_SUPPORTED,
    });
  });

  it("rejects comment attachments with PROOF_NOT_SUPPORTED", async () => {
    const { service } = setup();
    await expect(service.getProof(admin, TASK, CHIP)).rejects.toMatchObject({
      code: ErrorCode.PROOF_NOT_SUPPORTED,
      statusCode: 400,
    });
  });

  it("returns proof for Task Files PDFs", async () => {
    const { service, store } = setup();
    const proof = await service.getProof(admin, TASK, PDF);
    expect(proof.attachment.contentType).toBe("application/pdf");
    expect(proof.viewUrl.url).toContain(PDF);
    expect(store.gets.length).toBeGreaterThan(0);
  });

  it("hides projects the caller cannot see and unknown files", async () => {
    const { service } = setup();
    await expect(
      service.getProof(as(CLIENT, "client", ORG, HIDDEN_PROJECT), TASK, IMAGE),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NOT_FOUND, statusCode: 404 });
    await expect(
      service.getProof(as(ADMIN, "admin", OTHER_ORG), TASK, IMAGE),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NOT_FOUND });
    await expect(
      service.getProof(admin, TASK, "00000000-0000-4000-8000-000000000099"),
    ).rejects.toMatchObject({ code: ErrorCode.ATTACHMENT_NOT_FOUND, statusCode: 404 });
  });
});

describe("ProofingService annotations", () => {
  it("creates pins and rects with stable, never-reused numbers", async () => {
    const { service, events } = setup();
    const first = await service.createAnnotation(client, TASK, IMAGE, pin);
    const second = await service.createAnnotation(member, TASK, IMAGE, rect);
    expect(first).toMatchObject({ number: 1, kind: "pin", width: 0, height: 0, author: { id: CLIENT } });
    expect(second).toMatchObject({ number: 2, kind: "rect", x: 0.1, width: 0.3 });
    await service.deleteAnnotation(member, TASK, IMAGE, second.id);
    const third = await service.createAnnotation(member, TASK, IMAGE, pin);
    expect(third.number).toBe(3);
    expect(events.changes.map((c) => c.change)).toEqual(["created", "created", "deleted", "created"]);
  });

  it("rejects invalid geometry with PROOF_ANNOTATION_INVALID and writes nothing", async () => {
    const { service, repo, events } = setup();
    await expect(
      service.createAnnotation(member, TASK, IMAGE, { ...rect, x: 0.9 }),
    ).rejects.toMatchObject({ code: ErrorCode.PROOF_ANNOTATION_INVALID, statusCode: 400 });
    await expect(
      service.createAnnotation(member, TASK, IMAGE, { ...pin, page: 2 }),
    ).rejects.toMatchObject({ code: ErrorCode.PROOF_ANNOTATION_INVALID });
    expect(repo.annotations).toHaveLength(0);
    expect(repo.audits.rows).toHaveLength(0);
    expect(events.changes).toHaveLength(0);
  });

  it("allows page 2 on PDFs but not on images", async () => {
    const { service } = setup();
    const onPdf = await service.createAnnotation(member, TASK, PDF, { ...pin, page: 2, body: "page two" });
    expect(onPdf.page).toBe(2);
    await expect(
      service.createAnnotation(member, TASK, IMAGE, { ...pin, page: 2 }),
    ).rejects.toMatchObject({ code: ErrorCode.PROOF_ANNOTATION_INVALID });
  });

  it("writes audits without the annotation body", async () => {
    const { service, repo } = setup();
    const row = await service.createAnnotation(member, TASK, IMAGE, pin);
    await service.patchAnnotation(member, TASK, IMAGE, row.id, { body: "Secret revised text" });
    await service.patchAnnotation(member2, TASK, IMAGE, row.id, { resolved: true });
    await service.patchAnnotation(member2, TASK, IMAGE, row.id, { resolved: false });
    await service.deleteAnnotation(member, TASK, IMAGE, row.id);
    expect(repo.audits.rows.map((a) => a.action)).toEqual([
      AuditAction.PROOF_ANNOTATION_CREATED,
      AuditAction.PROOF_ANNOTATION_UPDATED,
      AuditAction.PROOF_ANNOTATION_RESOLVED,
      AuditAction.PROOF_ANNOTATION_RESOLVED,
      AuditAction.PROOF_ANNOTATION_DELETED,
    ]);
    for (const audit of repo.audits.rows) {
      expect(audit).toMatchObject({ resourceType: "proof_annotation", resourceId: row.id, taskId: TASK });
      expect(audit.metadata).toMatchObject({ attachmentId: IMAGE, annotationId: row.id, number: 1 });
    }
    expect(repo.audits.rows[2].metadata).toMatchObject({ resolved: true });
    expect(repo.audits.rows[3].metadata).toMatchObject({ resolved: false });
    const serialized = JSON.stringify(repo.audits.rows);
    expect(serialized).not.toContain("Logo too small");
    expect(serialized).not.toContain("Secret revised text");
  });

  it("lets only the author edit the body", async () => {
    const { service } = setup();
    const row = await service.createAnnotation(member, TASK, IMAGE, pin);
    for (const actor of [admin, manager, member2, client]) {
      await expect(
        service.patchAnnotation(actor, TASK, IMAGE, row.id, { body: "Hijack" }),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN, statusCode: 403 });
    }
    await expect(
      service.patchAnnotation(member, TASK, IMAGE, row.id, { body: "Edited" }),
    ).resolves.toMatchObject({ body: "Edited" });
  });

  it("lets the author and admin/manager/member resolve, but not another client", async () => {
    const { service } = setup();
    const byMember = await service.createAnnotation(member, TASK, IMAGE, pin);
    await expect(
      service.patchAnnotation(client, TASK, IMAGE, byMember.id, { resolved: true }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FORBIDDEN });
    const resolved = await service.patchAnnotation(member2, TASK, IMAGE, byMember.id, { resolved: true });
    expect(resolved).toMatchObject({ resolvedAt: NOW.toISOString(), resolvedBy: { id: MEMBER_2 } });
    const reopened = await service.patchAnnotation(manager, TASK, IMAGE, byMember.id, { resolved: false });
    expect(reopened).toMatchObject({ resolvedAt: null, resolvedBy: null });

    const byClient = await service.createAnnotation(client, TASK, IMAGE, pin);
    await expect(
      service.patchAnnotation(client, TASK, IMAGE, byClient.id, { resolved: true }),
    ).resolves.toMatchObject({ resolvedBy: { id: CLIENT } });
  });

  it("treats unchanged values as a no-op (no audit, no event)", async () => {
    const { service, repo, events } = setup();
    const row = await service.createAnnotation(member, TASK, IMAGE, pin);
    await service.patchAnnotation(member, TASK, IMAGE, row.id, { body: pin.body, resolved: false });
    expect(repo.audits.rows).toHaveLength(1);
    expect(events.changes).toHaveLength(1);
  });

  it("lets the author or admin/manager delete; not other members or clients", async () => {
    const { service, repo } = setup();
    const row = await service.createAnnotation(client, TASK, IMAGE, pin);
    await expect(service.deleteAnnotation(member, TASK, IMAGE, row.id)).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
    await expect(service.deleteAnnotation(manager, TASK, IMAGE, row.id)).resolves.toEqual({ id: row.id });
    const own = await service.createAnnotation(client, TASK, IMAGE, pin);
    await expect(service.deleteAnnotation(client, TASK, IMAGE, own.id)).resolves.toEqual({ id: own.id });
    const memberRow = await service.createAnnotation(member, TASK, IMAGE, pin);
    await expect(service.deleteAnnotation(client, TASK, IMAGE, memberRow.id)).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
    expect(repo.annotations.map((a) => a.id)).toEqual([memberRow.id]);
  });

  it("returns PROOF_ANNOTATION_NOT_FOUND for unknown or other-file annotations", async () => {
    const { service, repo } = setup();
    repo.attachments.push(attachment("00000000-0000-4000-8000-000000000094"));
    const other = await service.createAnnotation(member, TASK, "00000000-0000-4000-8000-000000000094", pin);
    await expect(
      service.patchAnnotation(member, TASK, IMAGE, other.id, { body: "x" }),
    ).rejects.toMatchObject({ code: ErrorCode.PROOF_ANNOTATION_NOT_FOUND, statusCode: 404 });
    await expect(service.deleteAnnotation(admin, TASK, IMAGE, other.id)).rejects.toMatchObject({
      code: ErrorCode.PROOF_ANNOTATION_NOT_FOUND,
    });
  });

  it("paginates by number with nextCursor", async () => {
    const { service } = setup();
    for (let i = 0; i < 5; i += 1) {
      await service.createAnnotation(member, TASK, IMAGE, pin);
    }
    const first = await service.listAnnotations(client, TASK, IMAGE, { limit: 2 });
    expect(first.annotations.map((a) => a.number)).toEqual([1, 2]);
    expect(first.nextCursor).toBe(2);
    const last = await service.listAnnotations(client, TASK, IMAGE, { cursor: 4, limit: 2 });
    expect(last.annotations.map((a) => a.number)).toEqual([5]);
    expect(last.nextCursor).toBeNull();
  });

  it("publishes IDs-only change events and survives publish failure", async () => {
    const { service, events, failures, repo } = setup();
    const row = await service.createAnnotation(member, TASK, IMAGE, pin);
    expect(events.changes[0]).toEqual({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      attachmentId: IMAGE,
      annotationId: row.id,
      change: "created",
      actorUserId: MEMBER,
      occurredAt: NOW,
    });
    events.fail = true;
    const second = await service.createAnnotation(member, TASK, IMAGE, rect);
    expect(repo.annotations).toHaveLength(2);
    expect(failures).toEqual([
      { event: "proof_annotation_changed", attachmentId: IMAGE, annotationId: second.id, change: "created" },
    ]);
  });

  it("refuses annotation on comment attachments", async () => {
    const { service } = setup();
    await expect(service.createAnnotation(member, TASK, CHIP, pin)).rejects.toMatchObject({
      code: ErrorCode.PROOF_NOT_SUPPORTED,
    });
  });
});

describe("ProofingService versions and approval", () => {
  const V2 = "00000000-0000-4000-8000-000000000094";

  it("approves the latest pending version; members cannot approve", async () => {
    const { service, repo } = setup();
    await expect(service.setApproval(member, TASK, IMAGE, "approved")).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
    });
    const approved = await service.setApproval(client, TASK, IMAGE, "approved");
    expect(approved.approvalStatus).toBe("approved");
    await expect(service.setApproval(client, TASK, IMAGE, "rejected")).rejects.toMatchObject({
      code: ErrorCode.PROOF_APPROVAL_INVALID,
    });
    expect(repo.audits.rows.some((a) => a.action === "proof.approval_changed")).toBe(true);
  });

  it("locks annotations after approval and on older versions", async () => {
    const { service, repo, store } = setup();
    const onV1 = await service.createAnnotation(member, TASK, IMAGE, pin);
    repo.attachments.push(
      attachment(V2, { proofRootId: IMAGE, version: 2, r2Key: `${KEY}-v2`, originalFilename: "mock-v2.png" }),
    );
    expect(onV1.attachmentId).toBe(IMAGE);
    await service.setApproval(client, TASK, V2, "approved");
    await expect(service.createAnnotation(member, TASK, V2, pin)).rejects.toMatchObject({
      code: ErrorCode.PROOF_VERSION_DECIDED,
    });
    await expect(service.patchAnnotation(member, TASK, IMAGE, onV1.id, { body: "nope" })).rejects.toMatchObject({
      code: ErrorCode.PROOF_VERSION_NOT_LATEST,
    });
    store.head = async () => ({ contentLength: 100, contentType: "image/png", etag: "e" });
    store.getRange = async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const init = await service.initiateVersionUpload(member, TASK, V2, {
      filename: "mock-v3.png",
      contentType: "image/png",
      byteSize: 100,
    });
    const v3 = await service.completeVersionUpload(member, TASK, V2, {
      attachmentId: init.attachmentId,
      filename: "mock-v3.png",
      contentType: "image/png",
      byteSize: 100,
    });
    expect(v3.version).toBe(3);
    expect(repo.attachments.filter((a) => a.proofRootId === IMAGE || a.id === IMAGE)).toHaveLength(3);
  });
});
