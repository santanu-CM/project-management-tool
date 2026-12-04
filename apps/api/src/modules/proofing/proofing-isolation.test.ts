import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { AuditWriteInput } from "../../lib/audit.js";
import type { ObjectStore } from "../../lib/object-store.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import type { ProofAnnotationChangedInput } from "./proofing.events.js";
import type {
  AnnotationGeometry,
  AnnotationPatch,
  AnnotationRecord,
  MemberRef,
  ProjectRef,
  ProofAttachmentRecord,
  ProofingRepository,
  TaskRef,
} from "./proofing.repository.js";
import { registerProofingRoutes } from "./proofing.routes.js";
import { ProofingService } from "./proofing.service.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const ADMIN_A = "00000000-0000-4000-8000-000000000002";
const MEMBER_A = "00000000-0000-4000-8000-000000000003";
const ADMIN_B = "00000000-0000-4000-8000-000000000004";
const CLIENT_A = "00000000-0000-4000-8000-000000000007";
const PROJECT_A1 = "00000000-0000-4000-8000-000000000021";
const PROJECT_A2 = "00000000-0000-4000-8000-000000000023";
const PROJECT_B = "00000000-0000-4000-8000-000000000022";
const TASK_A = "00000000-0000-4000-8000-000000000041";
const TASK_A2 = "00000000-0000-4000-8000-000000000043";
const TASK_B = "00000000-0000-4000-8000-000000000042";
const FILE_A = "00000000-0000-4000-8000-000000000091";
const FILE_A2 = "00000000-0000-4000-8000-000000000093";
const FILE_B = "00000000-0000-4000-8000-000000000092";
const NOTE_A = "00000000-0000-4000-8000-000000000501";
const NOTE_B = "00000000-0000-4000-8000-000000000502";
const NOW = new Date("2026-10-08T12:00:00.000Z");

class FakeStore implements ObjectStore {
  async presignPut() {
    return "https://minio.test/put";
  }
  async presignGet(input: { key: string }) {
    return `https://minio.test/${input.key}?sig=get`;
  }
  async head() {
    return null;
  }
  async get() {
    return null;
  }
  async getRange() {
    return null;
  }
  async delete() {}
}

class Store implements AuthRepository, OrgRepository, ProofingRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  projects: ProjectRef[] = [];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [];
  tasks: TaskRef[] = [];
  attachments: ProofAttachmentRecord[] = [];
  annotations: AnnotationRecord[] = [];
  seq = 0;

  async findUserByEmail(email: string) {
    return this.users.find((user) => user.email.toLowerCase() === email.toLowerCase()) ?? null;
  }
  async findUserById(id: string) {
    return this.users.find((user) => user.id === id) ?? null;
  }
  async createRefreshToken(): Promise<void> {}
  async findRefreshTokenByHash() {
    return null;
  }
  async rotateRefreshToken(): Promise<void> {}
  async revokeRefreshToken(): Promise<void> {}
  async createPasswordResetToken(): Promise<void> {}
  async findPasswordResetByHash() {
    return null;
  }
  async completePasswordReset(): Promise<void> {}
  async findOrgById(id: string) {
    return this.orgs.find((org) => org.id === id) ?? null;
  }
  async findOrgBySlug() {
    return null;
  }
  async listOrgsByIds(ids: string[]) {
    return this.orgs.filter((org) => ids.includes(org.id));
  }
  async listMembersPage(orgId: string, query: { limit: number; offset: number; q: string }) {
    const all = this.members.filter((row) => row.orgId === orgId);
    void query.q;
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listMembersForExport(orgId: string, _q: string, max: number) {
    return this.members.filter((row) => row.orgId === orgId).slice(0, max);
  }
  async findMember(orgId: string, userId: string) {
    const row = this.members.find((member) => member.orgId === orgId && member.userId === userId);
    return row ? { orgId: row.orgId, userId: row.userId, role: row.role, disabledAt: row.disabledAt } : null;
  }
  async countActiveAdmins() {
    return 1;
  }
  async setMemberDisabledAt(): Promise<never> {
    throw new Error("unused");
  }
  async findPendingInvite() {
    return null;
  }
  async findInviteByTokenHash() {
    return null;
  }
  async listInvitesPage() {
    return { rows: [] as never[], total: 0 };
  }
  async createOrgWithInvite(): Promise<never> {
    throw new Error("unused");
  }
  async createInvite(): Promise<never> {
    throw new Error("unused");
  }
  async writeAuditLog(): Promise<void> {}
  async acceptInvite(): Promise<never> {
    throw new Error("unused");
  }
  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null> {
    const row = this.projectMembers.find(
      (member) => member.orgId === orgId && member.projectId === projectId && member.userId === userId,
    );
    return row ? { userId: row.userId, role: row.role } : null;
  }
  async findTask(orgId: string, projectId: string, taskId: string) {
    return this.tasks.find((row) => row.id === taskId && row.orgId === orgId && row.projectId === projectId) ?? null;
  }
  async findAttachment(orgId: string, taskId: string, attachmentId: string) {
    return this.attachments.find((row) => row.id === attachmentId && row.orgId === orgId && row.taskId === taskId) ?? null;
  }
  async listVersionFamily(orgId: string, taskId: string, rootId: string) {
    return this.attachments
      .filter(
        (row) =>
          row.orgId === orgId &&
          row.taskId === taskId &&
          (row.id === rootId || row.proofRootId === rootId),
      )
      .sort((a, b) => a.version - b.version);
  }
  async createVersionRow(): Promise<never> {
    throw new Error("unused in isolation harness");
  }
  async setApprovalDecision(): Promise<never> {
    throw new Error("unused in isolation harness");
  }
  async countAnnotations(orgId: string, attachmentId: string) {
    return this.annotations.filter((row) => row.orgId === orgId && row.attachmentId === attachmentId).length;
  }
  async listAnnotations(orgId: string, attachmentId: string, page: { afterNumber: number; limit: number }) {
    return this.annotations
      .filter((row) => row.orgId === orgId && row.attachmentId === attachmentId && row.number > page.afterNumber)
      .slice(0, page.limit);
  }
  async findAnnotation(orgId: string, attachmentId: string, annotationId: string) {
    return (
      this.annotations.find(
        (row) => row.id === annotationId && row.orgId === orgId && row.attachmentId === attachmentId,
      ) ?? null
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
    this.seq += 1;
    const row = annotation(`00000000-0000-4000-8000-000000000${600 + this.seq}`, input.orgId, input.attachmentId, {
      projectId: input.projectId,
      taskId: input.taskId,
      number: 100 + this.seq,
      body: input.body,
      author: { id: input.authorId, name: "x" },
      ...input.geometry,
    });
    this.annotations.push(row);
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
    return row;
  }
  async deleteAnnotation(input: { orgId: string; attachmentId: string; annotationId: string }) {
    const before = this.annotations.length;
    this.annotations = this.annotations.filter(
      (row) => !(row.id === input.annotationId && row.orgId === input.orgId && row.attachmentId === input.attachmentId),
    );
    return this.annotations.length < before;
  }
}

function seedUser(id: string, email: string, name: string, orgId: string, role: OrgRole): AuthUserRecord {
  return { id, email, name, timezone: "UTC", passwordHash: "hashed", deletedAt: null, isPlatformSuperAdmin: false, orgs: [{ orgId, role }] };
}

function file(id: string, orgId: string, projectId: string, taskId: string, filename: string): ProofAttachmentRecord {
  return {
    id,
    orgId,
    projectId,
    taskId,
    commentId: null,
    kind: "file",
    uploadedByUserId: ADMIN_A,
    r2Key: `orgs/${orgId}/projects/${projectId}/tasks/${taskId}/${id}/${filename}`,
    originalFilename: filename,
    contentType: "image/png",
    byteSize: 12,
    version: 1,
    approvalStatus: "pending",
    proofRootId: null,
    approvalDecidedByUserId: null,
    approvalDecidedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function annotation(id: string, orgId: string, attachmentId: string, overrides: Partial<AnnotationRecord>): AnnotationRecord {
  return {
    id,
    orgId,
    projectId: PROJECT_A1,
    taskId: TASK_A,
    attachmentId,
    number: 1,
    kind: "pin",
    page: 1,
    x: 0.5,
    y: 0.5,
    width: 0,
    height: 0,
    body: "note",
    author: { id: ADMIN_A, name: "Acme Admin" },
    resolvedAt: null,
    resolvedBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

async function createHarness() {
  const store = new Store();
  store.orgs.push(
    { id: ORG_A, name: "Acme", slug: "acme", deletedAt: null },
    { id: ORG_B, name: "Globex", slug: "globex", deletedAt: null },
  );
  const adminA = seedUser(ADMIN_A, "admin-a@acme.example", "Acme Admin", ORG_A, "admin");
  const memberA = seedUser(MEMBER_A, "member-a@acme.example", "Acme Member", ORG_A, "member");
  const clientA = seedUser(CLIENT_A, "client-a@acme.example", "Acme Client", ORG_A, "client");
  const adminB = seedUser(ADMIN_B, "admin-b@globex.example", "Globex Admin", ORG_B, "admin");
  store.users.push(adminA, memberA, clientA, adminB);
  store.members.push(
    { orgId: ORG_A, userId: ADMIN_A, role: "admin", email: adminA.email, name: adminA.name, disabledAt: null },
    { orgId: ORG_A, userId: MEMBER_A, role: "member", email: memberA.email, name: memberA.name, disabledAt: null },
    { orgId: ORG_A, userId: CLIENT_A, role: "client", email: clientA.email, name: clientA.name, disabledAt: null },
    { orgId: ORG_B, userId: ADMIN_B, role: "admin", email: adminB.email, name: adminB.name, disabledAt: null },
  );
  store.projects.push(
    { id: PROJECT_A1, orgId: ORG_A },
    { id: PROJECT_A2, orgId: ORG_A },
    { id: PROJECT_B, orgId: ORG_B },
  );
  store.projectMembers.push(
    { orgId: ORG_A, projectId: PROJECT_A1, userId: MEMBER_A, role: "member" },
    { orgId: ORG_A, projectId: PROJECT_A1, userId: CLIENT_A, role: "client" },
  );
  store.tasks.push(
    { id: TASK_A, orgId: ORG_A, projectId: PROJECT_A1 },
    { id: TASK_A2, orgId: ORG_A, projectId: PROJECT_A2 },
    { id: TASK_B, orgId: ORG_B, projectId: PROJECT_B },
  );
  store.attachments.push(
    file(FILE_A, ORG_A, PROJECT_A1, TASK_A, "acme-secret.png"),
    file(FILE_A2, ORG_A, PROJECT_A2, TASK_A2, "acme-hidden.png"),
    file(FILE_B, ORG_B, PROJECT_B, TASK_B, "globex-secret.png"),
  );
  store.annotations.push(
    annotation(NOTE_A, ORG_A, FILE_A, { body: "Acme private note" }),
    annotation(NOTE_B, ORG_B, FILE_B, {
      projectId: PROJECT_B,
      taskId: TASK_B,
      body: "Globex private note",
      author: { id: ADMIN_B, name: "Globex Admin" },
    }),
  );

  const events: ProofAnnotationChangedInput[] = [];
  const jwt = createJwtSigner("proofing-isolation-secret", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerProofingRoutes(
    app,
    new ProofingService(
      store,
      new FakeStore(),
      { now: () => NOW },
      {
        async annotationChanged(input) {
          events.push(input);
        },
        async fileUploaded() {},
      },
      { r2PresignGetExpiresIn: "5m", r2PresignPutExpiresIn: "15m" },
    ),
    guards,
  );
  const token = async (user: AuthUserRecord) =>
    jwt.signAccessToken({ sub: user.id, orgId: user.orgs[0].orgId, isPlatformSuperAdmin: false });
  return {
    app,
    store,
    events,
    tokenA: await token(adminA),
    tokenMember: await token(memberA),
    tokenClient: await token(clientA),
    tokenB: await token(adminB),
  };
}

function proofUrl(orgId: string, projectId: string, taskId: string, fileId: string, suffix: string) {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/attachments/${fileId}${suffix}`;
}

function errorCode(body: unknown): string | undefined {
  return (body as { error?: { code?: string } } | null)?.error?.code;
}

function leaks(raw: string): boolean {
  const lower = raw.toLowerCase();
  return (
    lower.includes("r2key") ||
    lower.includes("minio.test") ||
    raw.includes("orgs/") ||
    raw.includes("private note") ||
    raw.includes("secret.png") ||
    raw.includes("hidden.png")
  );
}

describe("proofing tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  it("404s Globex reading an Acme proof through a Globex path with the Acme task id", async () => {
    harness = await createHarness();
    for (const suffix of ["/proof", "/annotations"]) {
      const res = await harness.app.inject({
        method: "GET",
        url: proofUrl(ORG_B, PROJECT_B, TASK_A, FILE_A, suffix),
        headers: { authorization: `Bearer ${harness.tokenB}` },
      });
      expect(res.statusCode).toBe(404);
      expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
      expect(leaks(res.body)).toBe(false);
    }
  });

  it("403s an Acme token on the Globex path/header", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: proofUrl(ORG_B, PROJECT_B, TASK_B, FILE_B, "/annotations"),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_B },
    });
    expect(res.statusCode).toBe(403);
    expect([ErrorCode.ORG_ACCESS_DENIED, ErrorCode.ORG_ID_MISMATCH]).toContain(errorCode(res.json()));
    expect(leaks(res.body)).toBe(false);
  });

  it("returns ATTACHMENT_NOT_FOUND when Globex guesses an Acme file id on a Globex task", async () => {
    harness = await createHarness();
    for (const [method, suffix, payload] of [
      ["GET", "/proof", undefined],
      ["GET", "/annotations", undefined],
      ["POST", "/annotations", { kind: "pin", x: 0.1, y: 0.1, body: "probe" }],
    ] as const) {
      const res = await harness.app.inject({
        method,
        url: proofUrl(ORG_B, PROJECT_B, TASK_B, FILE_A, suffix),
        headers: { authorization: `Bearer ${harness.tokenB}` },
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode).toBe(404);
      expect(errorCode(res.json())).toBe(ErrorCode.ATTACHMENT_NOT_FOUND);
      expect(leaks(res.body)).toBe(false);
    }
    expect(harness.store.annotations).toHaveLength(2);
    expect(harness.events).toHaveLength(0);
  });

  it("returns PROOF_ANNOTATION_NOT_FOUND when Globex guesses an Acme annotation id on its own file", async () => {
    harness = await createHarness();
    const patch = await harness.app.inject({
      method: "PATCH",
      url: proofUrl(ORG_B, PROJECT_B, TASK_B, FILE_B, `/annotations/${NOTE_A}`),
      headers: { authorization: `Bearer ${harness.tokenB}` },
      payload: { resolved: true },
    });
    expect(patch.statusCode).toBe(404);
    expect(errorCode(patch.json())).toBe(ErrorCode.PROOF_ANNOTATION_NOT_FOUND);
    const del = await harness.app.inject({
      method: "DELETE",
      url: proofUrl(ORG_B, PROJECT_B, TASK_B, FILE_B, `/annotations/${NOTE_A}`),
      headers: { authorization: `Bearer ${harness.tokenB}` },
    });
    expect(del.statusCode).toBe(404);
    expect(errorCode(del.json())).toBe(ErrorCode.PROOF_ANNOTATION_NOT_FOUND);
    expect(leaks(patch.body + del.body)).toBe(false);
    expect(harness.store.annotations.find((row) => row.id === NOTE_A)).toMatchObject({ resolvedAt: null });
    expect(harness.events).toHaveLength(0);
  });

  it("hides an unassigned project from an org member", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: proofUrl(ORG_A, PROJECT_A2, TASK_A2, FILE_A2, "/proof"),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
    expect(leaks(res.body)).toBe(false);
  });

  it("ignores a foreign orgId in the body and keeps the row in the URL org", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: proofUrl(ORG_A, PROJECT_A1, TASK_A, FILE_A, "/annotations"),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
      payload: { kind: "rect", x: 0.1, y: 0.1, width: 0.2, height: 0.2, body: "Client note", orgId: ORG_B },
    });
    expect(res.statusCode).toBe(201);
    const created = harness.store.annotations.at(-1)!;
    expect(created).toMatchObject({ orgId: ORG_A, projectId: PROJECT_A1, taskId: TASK_A, attachmentId: FILE_A });
    expect(res.body).not.toContain("r2Key");
    expect(res.body).not.toContain("orgs/");
    expect(harness.events).toEqual([expect.objectContaining({ orgId: ORG_A, change: "created" })]);
  });

  it("lists only the caller's org annotations and returns a proof without the storage key field", async () => {
    harness = await createHarness();
    const list = await harness.app.inject({
      method: "GET",
      url: proofUrl(ORG_A, PROJECT_A1, TASK_A, FILE_A, "/annotations"),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain("Acme private note");
    expect(list.body).not.toContain("Globex");
    expect(list.body).not.toContain("orgs/");

    const proof = await harness.app.inject({
      method: "GET",
      url: proofUrl(ORG_A, PROJECT_A1, TASK_A, FILE_A, "/proof"),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(proof.statusCode).toBe(200);
    const data = (proof.json() as { data: Record<string, unknown> }).data;
    expect(data.attachment).not.toHaveProperty("r2Key");
    expect(proof.body).not.toContain("r2Key");
    expect(proof.body).not.toContain("Globex");
  });

  it("rejects unknown fields and out-of-bounds geometry", async () => {
    harness = await createHarness();
    const strict = await harness.app.inject({
      method: "POST",
      url: proofUrl(ORG_A, PROJECT_A1, TASK_A, FILE_A, "/annotations"),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
      payload: { kind: "pin", x: 0.1, y: 0.1, body: "x", authorId: ADMIN_A },
    });
    expect(strict.statusCode).toBe(400);
    expect(errorCode(strict.json())).toBe(ErrorCode.VALIDATION_ERROR);
    const outside = await harness.app.inject({
      method: "POST",
      url: proofUrl(ORG_A, PROJECT_A1, TASK_A, FILE_A, "/annotations"),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
      payload: { kind: "rect", x: 0.9, y: 0.1, width: 0.5, height: 0.1, body: "x" },
    });
    expect(outside.statusCode).toBe(400);
    expect(errorCode(outside.json())).toBe(ErrorCode.PROOF_ANNOTATION_INVALID);
    expect(harness.store.annotations).toHaveLength(2);
  });

  it("forbids a client deleting another user's annotation", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "DELETE",
      url: proofUrl(ORG_A, PROJECT_A1, TASK_A, FILE_A, `/annotations/${NOTE_A}`),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(res.statusCode).toBe(403);
    expect(errorCode(res.json())).toBe(ErrorCode.AUTH_FORBIDDEN);
    expect(harness.store.annotations).toHaveLength(2);
  });
});
