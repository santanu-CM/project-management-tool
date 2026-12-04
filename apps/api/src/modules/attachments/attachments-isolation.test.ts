import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole, ProofApprovalStatus } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import type { ObjectStore } from "../../lib/object-store.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import type {
  AttachmentRecord,
  AttachmentsRepository,
  MemberRef,
  ProjectRef,
  TaskRef,
} from "./attachments.repository.js";
import { registerAttachmentRoutes } from "./attachments.routes.js";
import { AttachmentsService } from "./attachments.service.js";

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
const ATTACHMENT_A = "00000000-0000-4000-8000-000000000091";
const ATTACHMENT_B = "00000000-0000-4000-8000-000000000092";
const NOW = new Date("2026-09-16T12:00:00.000Z");

class FakeStore implements ObjectStore {
  async presignPut(input: { key: string }) {
    return `https://minio.test/${input.key}?sig=put`;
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

class Store implements AuthRepository, OrgRepository, AttachmentsRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  projects: ProjectRef[] = [];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [];
  tasks: TaskRef[] = [];
  attachments: AttachmentRecord[] = [];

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
    const all = this.members.filter((row: { orgId: string }) => row.orgId === orgId);
    void query.q;
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listMembersForExport(orgId: string, _q: string, max: number) {
    return this.members.filter((row: { orgId: string }) => row.orgId === orgId).slice(0, max);
  }
  async findMember(orgId: string, userId: string) {
    const row = this.members.find((member) => member.orgId === orgId && member.userId === userId);
    return row
      ? { orgId: row.orgId, userId: row.userId, role: row.role, disabledAt: row.disabledAt }
      : null;
  }
  async countActiveAdmins(orgId: string) {
    return this.members.filter(
      (member) => member.orgId === orgId && member.role === "admin" && member.disabledAt === null,
    ).length;
  }
  async setMemberDisabledAt(orgId: string, userId: string, disabledAt: Date | null) {
    const row = this.members.find((member) => member.orgId === orgId && member.userId === userId);
    if (!row) throw new Error("member not found");
    row.disabledAt = disabledAt;
    return { orgId: row.orgId, userId: row.userId, role: row.role, disabledAt: row.disabledAt };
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
  async listAttachments(orgId: string, taskId: string) {
    return this.attachments.filter(
      (row) => row.orgId === orgId && row.taskId === taskId && row.kind === "file",
    );
  }
  async findAttachment(orgId: string, taskId: string, attachmentId: string) {
    return (
      this.attachments.find((row) => row.id === attachmentId && row.orgId === orgId && row.taskId === taskId) ??
      null
    );
  }
  async findCommentAuthor() {
    return null;
  }
  async createAttachment(): Promise<never> {
    throw new Error("unused");
  }
  async deleteAttachment() {
    return false;
  }
  async deleteAttachmentFamily(orgId: string, taskId: string, attachmentId: string) {
    const row = this.attachments.find(
      (item) => item.id === attachmentId && item.orgId === orgId && item.taskId === taskId,
    );
    if (!row) return null;
    const rootId = row.proofRootId ?? row.id;
    const family = this.attachments.filter(
      (item) =>
        item.orgId === orgId &&
        item.taskId === taskId &&
        (item.id === rootId || item.proofRootId === rootId),
    );
    this.attachments = this.attachments.filter((item) => !family.includes(item));
    return { r2Keys: family.map((item) => item.r2Key) };
  }
}

function seedUser(id: string, email: string, name: string, orgId: string, role: OrgRole): AuthUserRecord {
  return {
    id,
    email,
    name,
    timezone: "UTC",
    passwordHash: "hashed",
    deletedAt: null,
    isPlatformSuperAdmin: false,
    orgs: [{ orgId, role }],
  };
}

function attachment(
  id: string,
  orgId: string,
  projectId: string,
  taskId: string,
  filename: string,
): AttachmentRecord {
  return {
    id,
    orgId,
    projectId,
    taskId,
    uploadedByUserId: ADMIN_A,
    commentId: null,
    kind: "file",
    r2Key: `orgs/${orgId}/projects/${projectId}/tasks/${taskId}/${id}/${filename}`,
    originalFilename: filename,
    contentType: "image/png",
    byteSize: 12,
    version: 1,
    approvalStatus: "pending" as ProofApprovalStatus,
    proofRootId: null,
    approvalDecidedByUserId: null,
    approvalDecidedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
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
    { orgId: ORG_A, projectId: PROJECT_A1, userId: ADMIN_A, role: "admin" },
    { orgId: ORG_A, projectId: PROJECT_A1, userId: MEMBER_A, role: "member" },
    { orgId: ORG_A, projectId: PROJECT_A1, userId: CLIENT_A, role: "client" },
    { orgId: ORG_B, projectId: PROJECT_B, userId: ADMIN_B, role: "admin" },
  );
  store.tasks.push(
    { id: TASK_A, orgId: ORG_A, projectId: PROJECT_A1 },
    { id: TASK_A2, orgId: ORG_A, projectId: PROJECT_A2 },
    { id: TASK_B, orgId: ORG_B, projectId: PROJECT_B },
  );
  store.attachments.push(
    attachment(ATTACHMENT_A, ORG_A, PROJECT_A1, TASK_A, "acme-secret.png"),
    attachment(ATTACHMENT_B, ORG_B, PROJECT_B, TASK_B, "globex-secret.png"),
  );

  const jwt = createJwtSigner("attachments-isolation-secret", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerAttachmentRoutes(
    app,
    new AttachmentsService(
      store,
      new FakeStore(),
      { now: () => NOW },
      { uuid: () => "00000000-0000-4000-8000-000000000099" },
      { r2PresignPutExpiresIn: "15m", r2PresignGetExpiresIn: "5m" },
    ),
    guards,
  );
  const token = async (user: AuthUserRecord) =>
    jwt.signAccessToken({
      sub: user.id,
      orgId: user.orgs[0].orgId,
      isPlatformSuperAdmin: false,
    });
  return {
    app,
    tokenA: await token(adminA),
    tokenMember: await token(memberA),
    tokenClient: await token(clientA),
    tokenB: await token(adminB),
  };
}

function attachmentsUrl(orgId: string, projectId: string, taskId: string, suffix = "") {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/attachments${suffix}`;
}

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || !("error" in body)) {
    return undefined;
  }
  return (body as { error?: { code?: string } }).error?.code;
}

function leaksStorage(raw: string): boolean {
  const lower = raw.toLowerCase();
  return (
    lower.includes("r2key") ||
    lower.includes("r2_key") ||
    lower.includes("uploadurl") ||
    lower.includes("downloadurl") ||
    lower.includes("x-amz-signature") ||
    lower.includes("minio.test") ||
    raw.includes("orgs/")
  );
}

describe("attachment tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  it("returns 404 without keys or URLs when Org A lists Org B's task", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_A, PROJECT_A1, TASK_B),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
    expect(leaksStorage(res.body)).toBe(false);
    expect(res.body).not.toContain("Globex");
  });

  it("lists Acme metadata without r2Key, URL, or Globex rows", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("acme-secret.png");
    expect(res.body).not.toContain("globex-secret.png");
    expect(res.body).not.toContain("r2Key");
    expect(res.body).not.toContain("minio.test");
    expect(res.body).not.toContain("orgs/");
  });

  it("returns 404 without a presigned URL when Globex initiates on an Acme task id", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: attachmentsUrl(ORG_B, PROJECT_B, TASK_A, "/uploads"),
      headers: {
        authorization: `Bearer ${harness.tokenB}`,
        "x-org-id": ORG_B,
        "content-type": "application/json",
      },
      payload: { filename: "stolen.png", contentType: "image/png", byteSize: 12 },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
    expect(leaksStorage(res.body)).toBe(false);
  });

  it("rejects Org A using Org B path/header to download Globex files", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_B, PROJECT_B, TASK_B, `/${ATTACHMENT_B}/download`),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_B },
    });
    expect(res.statusCode).toBe(403);
    expect([ErrorCode.ORG_ACCESS_DENIED, ErrorCode.ORG_ID_MISMATCH]).toContain(errorCode(res.json()));
    expect(leaksStorage(res.body)).toBe(false);
    expect(res.body).not.toContain("Globex");
  });

  it("returns ATTACHMENT_NOT_FOUND without a URL when Globex guesses an Acme attachment id on a Globex task", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_B, PROJECT_B, TASK_B, `/${ATTACHMENT_A}/download`),
      headers: { authorization: `Bearer ${harness.tokenB}`, "x-org-id": ORG_B },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.ATTACHMENT_NOT_FOUND);
    expect(leaksStorage(res.body)).toBe(false);
  });

  it("hides an unassigned project from an org member", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_A, PROJECT_A2, TASK_A2),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
    expect(leaksStorage(res.body)).toBe(false);
  });

  it("lets a client initiate on their org task, 404s across orgs, and forbids delete", async () => {
    harness = await createHarness();
    const upload = await harness.app.inject({
      method: "POST",
      url: attachmentsUrl(ORG_A, PROJECT_A1, TASK_A, "/uploads"),
      headers: {
        authorization: `Bearer ${harness.tokenClient}`,
        "content-type": "application/json",
      },
      payload: { filename: "client.png", contentType: "image/png", byteSize: 12 },
    });
    expect(upload.statusCode).toBe(201);
    expect(errorCode(upload.json())).toBeUndefined();
    expect((upload.json() as { data: { uploadUrl: string } }).data.uploadUrl).toContain("sig=put");

    const cross = await harness.app.inject({
      method: "POST",
      url: attachmentsUrl(ORG_A, PROJECT_A1, TASK_B, "/uploads"),
      headers: {
        authorization: `Bearer ${harness.tokenClient}`,
        "content-type": "application/json",
      },
      payload: { filename: "stolen.png", contentType: "image/png", byteSize: 12 },
    });
    expect(cross.statusCode).toBe(404);
    expect(errorCode(cross.json())).toBe(ErrorCode.TASK_NOT_FOUND);
    expect(leaksStorage(cross.body)).toBe(false);

    const del = await harness.app.inject({
      method: "DELETE",
      url: attachmentsUrl(ORG_A, PROJECT_A1, TASK_A, `/${ATTACHMENT_A}`),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(del.statusCode).toBe(403);
    expect(errorCode(del.json())).toBe(ErrorCode.AUTH_FORBIDDEN);
    expect(leaksStorage(del.body)).toBe(false);
  });

  it("lets a client list and download Acme files but not guess a Globex key from the list", async () => {
    harness = await createHarness();
    const list = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain("r2Key");
    expect(list.body).not.toContain("orgs/");

    const download = await harness.app.inject({
      method: "GET",
      url: attachmentsUrl(ORG_A, PROJECT_A1, TASK_A, `/${ATTACHMENT_A}/download`),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(download.statusCode).toBe(200);
    expect(download.json()).toMatchObject({
      success: true,
      data: { id: ATTACHMENT_A },
    });
    expect((download.json() as { data: { downloadUrl: string } }).data.downloadUrl).toContain("sig=get");
  });
});
