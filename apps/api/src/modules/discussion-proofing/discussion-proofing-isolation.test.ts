import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { ObjectStore } from "../../lib/object-store.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import type {
  DiscussionProofAttachmentRecord,
  DiscussionProofingRepository,
  DiscussionRef,
  ProjectRef,
} from "./discussion-proofing.repository.js";
import { registerDiscussionProofingRoutes } from "./discussion-proofing.routes.js";
import { DiscussionProofingService } from "./discussion-proofing.service.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const ADMIN_A = "00000000-0000-4000-8000-000000000002";
const ADMIN_B = "00000000-0000-4000-8000-000000000004";
const PROJECT_A = "00000000-0000-4000-8000-000000000021";
const PROJECT_B = "00000000-0000-4000-8000-000000000022";
const DISCUSSION_A = "00000000-0000-4000-8000-000000000031";
const DISCUSSION_B = "00000000-0000-4000-8000-000000000032";
const FILE_A = "00000000-0000-4000-8000-000000000091";
const FILE_B = "00000000-0000-4000-8000-000000000092";
const NOW = new Date("2026-10-08T12:00:00.000Z");

class FakeStore implements ObjectStore {
  async presignPut() {
    return "https://minio.test/put";
  }
  async presignGet(input: { key: string }) {
    return `https://minio.test/${input.key}`;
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

class Store implements AuthRepository, OrgRepository, DiscussionProofingRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  projects: ProjectRef[] = [];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [];
  discussions: DiscussionRef[] = [];
  attachments: DiscussionProofAttachmentRecord[] = [];

  async findUserByEmail(email: string) {
    return this.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null;
  }
  async findUserById(id: string) {
    return this.users.find((u) => u.id === id) ?? null;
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
    return this.orgs.find((o) => o.id === id) ?? null;
  }
  async findOrgBySlug() {
    return null;
  }
  async listOrgsByIds(ids: string[]) {
    return this.orgs.filter((o) => ids.includes(o.id));
  }
  async listMembersPage(orgId: string, query: { limit: number; offset: number; q: string }) {
    const all = this.members.filter((m) => m.orgId === orgId);
    void query.q;
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listMembersForExport(orgId: string, _q: string, max: number) {
    return this.members.filter((m) => m.orgId === orgId).slice(0, max);
  }
  async findMember(orgId: string, userId: string) {
    const row = this.members.find((m) => m.orgId === orgId && m.userId === userId);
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
    throw new Error("not used in this test");
  }
  async createInvite(): Promise<never> {
    throw new Error("not used in this test");
  }
  async writeAuditLog(): Promise<void> {}
  async acceptInvite(): Promise<never> {
    throw new Error("not used in this test");
  }
  async findProject(orgId: string, projectId: string) {
    return this.projects.find((p) => p.id === projectId && p.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
    const row = this.projectMembers.find(
      (m) => m.orgId === orgId && m.projectId === projectId && m.userId === userId,
    );
    return row ? { userId: row.userId, role: row.role } : null;
  }
  async findDiscussion(orgId: string, projectId: string, discussionId: string) {
    return (
      this.discussions.find(
        (d) => d.id === discussionId && d.orgId === orgId && d.projectId === projectId,
      ) ?? null
    );
  }
  async isParticipant() {
    return true;
  }
  async listEligibleParticipantIds() {
    return [];
  }
  async listActiveAdminManagerIds() {
    return [];
  }
  async findAttachment(orgId: string, discussionId: string, attachmentId: string) {
    return (
      this.attachments.find(
        (a) => a.id === attachmentId && a.orgId === orgId && a.discussionId === discussionId,
      ) ?? null
    );
  }
  async listVersionFamily(orgId: string, discussionId: string, rootId: string) {
    return this.attachments.filter(
      (a) =>
        a.orgId === orgId &&
        a.discussionId === discussionId &&
        (a.id === rootId || a.proofRootId === rootId),
    );
  }
  async createVersionRow(): Promise<never> {
    throw new Error("unused");
  }
  async setApprovalDecision(): Promise<null> {
    return null;
  }
  async countAnnotations() {
    return 0;
  }
  async listAnnotations() {
    return [];
  }
  async findAnnotation() {
    return null;
  }
  async createAnnotation(): Promise<never> {
    throw new Error("unused");
  }
  async updateAnnotation() {
    return null;
  }
  async deleteAnnotation() {
    return false;
  }
}

function file(
  id: string,
  orgId: string,
  projectId: string,
  discussionId: string,
  filename: string,
): DiscussionProofAttachmentRecord {
  return {
    id,
    orgId,
    projectId,
    discussionId,
    messageId: "00000000-0000-4000-8000-000000000041",
    uploadedByUserId: ADMIN_A,
    r2Key: `orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/${id}/${filename}`,
    originalFilename: filename,
    contentType: "image/png",
    byteSize: 64,
    version: 1,
    approvalStatus: "pending",
    proofRootId: null,
    approvalDecidedByUserId: null,
    approvalDecidedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

async function createHarness() {
  const store = new Store();
  const adminA: AuthUserRecord = {
    id: ADMIN_A,
    email: "admin-a@test.local",
    name: "Admin A",
    passwordHash: "x",
    orgs: [{ orgId: ORG_A, role: "admin" }],
    isPlatformSuperAdmin: false,
    timezone: "UTC",
    deletedAt: null,
  };
  const adminB: AuthUserRecord = {
    id: ADMIN_B,
    email: "admin-b@test.local",
    name: "Admin B",
    passwordHash: "x",
    orgs: [{ orgId: ORG_B, role: "admin" }],
    isPlatformSuperAdmin: false,
    timezone: "UTC",
    deletedAt: null,
  };
  store.users.push(adminA, adminB);
  store.orgs.push(
    { id: ORG_A, name: "Acme", slug: "acme", deletedAt: null },
    { id: ORG_B, name: "Globex", slug: "globex", deletedAt: null },
  );
  store.members.push(
    { orgId: ORG_A, userId: ADMIN_A, role: "admin", email: adminA.email, name: adminA.name, disabledAt: null },
    { orgId: ORG_B, userId: ADMIN_B, role: "admin", email: adminB.email, name: adminB.name, disabledAt: null },
  );
  store.projects.push({ id: PROJECT_A, orgId: ORG_A }, { id: PROJECT_B, orgId: ORG_B });
  store.discussions.push(
    {
      id: DISCUSSION_A,
      orgId: ORG_A,
      projectId: PROJECT_A,
      visibility: "public",
      archivedAt: null,
      deletedAt: null,
    },
    {
      id: DISCUSSION_B,
      orgId: ORG_B,
      projectId: PROJECT_B,
      visibility: "public",
      archivedAt: null,
      deletedAt: null,
    },
  );
  store.attachments.push(
    file(FILE_A, ORG_A, PROJECT_A, DISCUSSION_A, "acme-secret.png"),
    file(FILE_B, ORG_B, PROJECT_B, DISCUSSION_B, "globex-secret.png"),
  );

  const jwt = createJwtSigner("discussion-proof-isolation", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerDiscussionProofingRoutes(
    app,
    new DiscussionProofingService(
      store,
      new FakeStore(),
      { now: () => NOW },
      { async annotationChanged() {}, async fileUploaded() {} },
      { r2PresignGetExpiresIn: "5m", r2PresignPutExpiresIn: "15m" },
    ),
    guards,
  );
  return {
    app,
    tokenA: await jwt.signAccessToken({ sub: adminA.id, orgId: ORG_A, isPlatformSuperAdmin: false }),
    tokenB: await jwt.signAccessToken({ sub: adminB.id, orgId: ORG_B, isPlatformSuperAdmin: false }),
  };
}

function url(orgId: string, projectId: string, discussionId: string, fileId: string, suffix: string) {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/discussions/${discussionId}/attachments/${fileId}${suffix}`;
}

function errorCode(body: unknown): string | undefined {
  return (body as { error?: { code?: string } } | null)?.error?.code;
}

describe("discussion proofing tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    if (harness) await harness.app.close();
  });

  it("404s cross-org proof read with Acme file on Globex path", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: url(ORG_B, PROJECT_B, DISCUSSION_B, FILE_A, "/proof"),
      headers: { authorization: `Bearer ${harness.tokenB}` },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.DISCUSSION_ATTACHMENT_NOT_FOUND);
    expect(res.body).not.toContain("acme-secret");
  });

  it("403s Acme token with Globex org header", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: url(ORG_B, PROJECT_B, DISCUSSION_B, FILE_B, "/proof"),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_B },
    });
    expect(res.statusCode).toBe(403);
    expect([ErrorCode.ORG_ACCESS_DENIED, ErrorCode.ORG_ID_MISMATCH]).toContain(errorCode(res.json()));
  });
});
