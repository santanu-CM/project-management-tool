import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { ObjectStore } from "../../lib/object-store.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type {
  InviteRecord,
  OrgMemberRecord,
  OrgRecord,
  OrgRepository,
} from "../orgs/orgs.repository.js";
import { IMPORT_SOURCE_TEAM_MEMBERS_CSV, type ImportBatchSummary } from "./imports.constants.js";
import type { ImportBatchRecord, ImportsRepository, OrgMemberEmailRef } from "./imports.repository.js";
import { registerImportRoutes } from "./imports.routes.js";
import { ImportsService } from "./imports.service.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const ADMIN_A = "00000000-0000-4000-8000-000000000002";
const MEMBER_A = "00000000-0000-4000-8000-000000000003";
const CLIENT_A = "00000000-0000-4000-8000-000000000007";
const MANAGER_A = "00000000-0000-4000-8000-000000000005";
const ADMIN_B = "00000000-0000-4000-8000-000000000004";
const BATCH_A = "00000000-0000-4000-8000-0000000000aa";
const NOW = new Date("2026-09-24T12:00:00.000Z");

class FakeObjectStore implements ObjectStore {
  objects = new Map<string, { bytes: Buffer; contentType: string }>();

  async presignPut(input: { key: string }) {
    return `https://minio.test/${input.key}?sig=put`;
  }
  async presignGet(input: { key: string }) {
    return `https://minio.test/${input.key}?sig=get`;
  }
  async head(key: string) {
    const row = this.objects.get(key);
    if (!row) {
      return null;
    }
    return { contentLength: row.bytes.length, contentType: row.contentType };
  }
  async get(key: string) {
    return this.objects.get(key)?.bytes ?? null;
  }
  async getRange() {
    return null;
  }
  async delete() {}

  put(key: string, csv: string) {
    this.objects.set(key, { bytes: Buffer.from(csv, "utf8"), contentType: "text/csv" });
  }
}

class IsolationStore implements AuthRepository, OrgRepository, ImportsRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  invites: InviteRecord[] = [];
  batches: ImportBatchRecord[] = [];

  async findUserByEmail(email: string) {
    const user = this.users.find((row) => row.email.toLowerCase() === email.toLowerCase()) ?? null;
    return user ? this.withActiveOrgs(user) : null;
  }
  async findUserById(id: string) {
    const user = this.users.find((row) => row.id === id) ?? null;
    return user ? this.withActiveOrgs(user) : null;
  }
  private withActiveOrgs(user: AuthUserRecord): AuthUserRecord {
    return {
      ...user,
      orgs: this.members
        .filter((member) => member.userId === user.id && member.disabledAt === null)
        .map((member) => ({ orgId: member.orgId, role: member.role })),
    };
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
    if (!row) {
      throw new Error("missing");
    }
    row.disabledAt = disabledAt;
    return { orgId: row.orgId, userId: row.userId, role: row.role, disabledAt: row.disabledAt };
  }
  async findPendingInvite(orgId: string, email: string) {
    return (
      this.invites.find(
        (invite) =>
          invite.orgId === orgId &&
          invite.email.toLowerCase() === email.toLowerCase() &&
          invite.status === "pending",
      ) ?? null
    );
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

  async createBatch(input: {
    id: string;
    orgId: string;
    uploadedByUserId: string;
    source: string;
    fileReference: string;
    summary: ImportBatchSummary;
  }) {
    const row: ImportBatchRecord = {
      id: input.id,
      orgId: input.orgId,
      projectId: null,
      uploadedByUserId: input.uploadedByUserId,
      source: input.source,
      status: "pending",
      fileReference: input.fileReference,
      summary: input.summary,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.batches.push(row);
    return row;
  }
  async findBatch(orgId: string, batchId: string) {
    return this.batches.find((row) => row.id === batchId && row.orgId === orgId) ?? null;
  }
  async updateBatch(orgId: string, batchId: string, data: { summary: ImportBatchSummary }) {
    const row = await this.findBatch(orgId, batchId);
    if (!row) {
      throw new Error("missing");
    }
    row.summary = data.summary;
    row.updatedAt = NOW;
    return row;
  }
  async listMemberEmails(orgId: string): Promise<OrgMemberEmailRef[]> {
    return this.members
      .filter((row) => row.orgId === orgId)
      .map((row) => ({ email: row.email, disabledAt: row.disabledAt }));
  }
  async listPendingInviteEmails(orgId: string) {
    return this.invites
      .filter((invite) => invite.orgId === orgId && invite.status === "pending")
      .map((invite) => invite.email);
  }
  async countBatchRows() {
    return 0;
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

async function createHarness() {
  const store = new IsolationStore();
  const objectStore = new FakeObjectStore();
  store.orgs.push(
    { id: ORG_A, name: "Acme", slug: "acme", deletedAt: null },
    { id: ORG_B, name: "Globex", slug: "globex", deletedAt: null },
  );
  const adminA = seedUser(ADMIN_A, "admin-a@acme.example", "Acme Admin", ORG_A, "admin");
  const managerA = seedUser(MANAGER_A, "manager-a@acme.example", "Acme Manager", ORG_A, "manager");
  const memberA = seedUser(MEMBER_A, "member-a@acme.example", "Acme Member", ORG_A, "member");
  const clientA = seedUser(CLIENT_A, "client-a@acme.example", "Acme Client", ORG_A, "client");
  const adminB = seedUser(ADMIN_B, "admin-b@globex.example", "Globex Admin", ORG_B, "admin");
  store.users.push(adminA, managerA, memberA, clientA, adminB);
  store.members.push(
    {
      orgId: ORG_A,
      userId: ADMIN_A,
      role: "admin",
      email: adminA.email,
      name: adminA.name,
      disabledAt: null,
    },
    {
      orgId: ORG_A,
      userId: MANAGER_A,
      role: "manager",
      email: managerA.email,
      name: managerA.name,
      disabledAt: null,
    },
    {
      orgId: ORG_A,
      userId: MEMBER_A,
      role: "member",
      email: memberA.email,
      name: memberA.name,
      disabledAt: null,
    },
    {
      orgId: ORG_A,
      userId: CLIENT_A,
      role: "client",
      email: clientA.email,
      name: clientA.name,
      disabledAt: null,
    },
    {
      orgId: ORG_B,
      userId: ADMIN_B,
      role: "admin",
      email: adminB.email,
      name: adminB.name,
      disabledAt: null,
    },
  );

  const jwt = createJwtSigner("imports-isolation-secret", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerImportRoutes(
    app,
    new ImportsService(store, objectStore, { now: () => NOW }, { uuid: () => BATCH_A }),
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
    store,
    objectStore,
    tokenA: await token(adminA),
    tokenManager: await token(managerA),
    tokenMember: await token(memberA),
    tokenClient: await token(clientA),
    tokenB: await token(adminB),
  };
}

describe("imports tenant isolation + HTTP permissions", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  it("member and client get 403 on import routes", async () => {
    harness = await createHarness();
    for (const token of [harness.tokenMember, harness.tokenClient]) {
      const res = await harness.app.inject({
        method: "POST",
        url: `/api/v1/orgs/${ORG_A}/imports/upload-url`,
        headers: { authorization: `Bearer ${token}`, "x-org-id": ORG_A },
        payload: {
          filename: "team.csv",
          contentType: "text/csv",
          byteSize: 40,
          source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe(ErrorCode.AUTH_FORBIDDEN);
    }
  });

  it("Org B cannot GET or confirm Org A batchId", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/upload-url`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
      payload: {
        filename: "team.csv",
        contentType: "text/csv",
        byteSize: 80,
        source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
      },
    });
    expect(created.statusCode).toBe(201);
    const batchId = created.json().data.batchId as string;
    const fileReference = created.json().data.fileReference as string;
    harness.objectStore.put(fileReference, "email,name,role\nnew@example.com,New,member\n");
    await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/${batchId}/parse`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });

    const getCross = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_B}/imports/${batchId}`,
      headers: { authorization: `Bearer ${harness.tokenB}`, "x-org-id": ORG_B },
    });
    expect(getCross.statusCode).toBe(404);
    expect(getCross.json().error.code).toBe(ErrorCode.IMPORT_NOT_FOUND);

    const confirmCross = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_B}/imports/${batchId}/confirm`,
      headers: { authorization: `Bearer ${harness.tokenB}`, "x-org-id": ORG_B },
      payload: { mapping: { email: "email", name: "name", role: "role" } },
    });
    expect(confirmCross.statusCode).toBe(404);
    expect(confirmCross.json().error.code).toBe(ErrorCode.IMPORT_NOT_FOUND);
  });

  it("admin happy path: parse -> preview ALREADY_MEMBER -> confirm pending+confirmed", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/upload-url`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
      payload: {
        filename: "team.csv",
        contentType: "text/csv",
        byteSize: 120,
        source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
      },
    });
    expect(created.statusCode).toBe(201);
    const { batchId, fileReference } = created.json().data as {
      batchId: string;
      fileReference: string;
    };
    harness.objectStore.put(
      fileReference,
      "email,name,role\nnewbie@example.com,Newbie,member\nmember-a@acme.example,Acme Member,member\n",
    );

    const parsed = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/${batchId}/parse`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(parsed.statusCode).toBe(200);
    expect(parsed.json().data.batch.summary.phase).toBe("parsed");

    const preview = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/${batchId}/preview`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
      payload: { mapping: { email: "email", name: "name", role: "role" } },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data.counts).toEqual({ valid: 1, skipped: 1, failed: 0 });
    expect(
      preview.json().data.rows.find((r: { email?: string }) => r.email === "member-a@acme.example")
        ?.reason,
    ).toBe("ALREADY_MEMBER");

    const confirmed = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/${batchId}/confirm`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
      payload: { mapping: { email: "email", name: "name", role: "role" } },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.batch.status).toBe("pending");
    expect(confirmed.json().data.batch.summary.phase).toBe("confirmed");
    expect(confirmed.json().data.batch.summary.processingNote).toContain("not started");
    expect(await harness.store.countBatchRows()).toBe(0);
    expect(harness.store.invites).toHaveLength(0);

    const status = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/imports/${batchId}`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(status.json().data.batch.status).toBe("pending");
    expect(status.json().data.batch.summary.phase).toBe("confirmed");
  });

  it("manager preview of role=admin -> ROLE_NOT_ALLOWED", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/upload-url`,
      headers: { authorization: `Bearer ${harness.tokenManager}`, "x-org-id": ORG_A },
      payload: {
        filename: "team.csv",
        contentType: "text/csv",
        byteSize: 60,
        source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
      },
    });
    const { batchId, fileReference } = created.json().data as {
      batchId: string;
      fileReference: string;
    };
    harness.objectStore.put(fileReference, "email,role\nnew@example.com,admin\n");
    await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/${batchId}/parse`,
      headers: { authorization: `Bearer ${harness.tokenManager}`, "x-org-id": ORG_A },
    });
    const preview = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/${batchId}/preview`,
      headers: { authorization: `Bearer ${harness.tokenManager}`, "x-org-id": ORG_A },
      payload: { mapping: { email: "email", role: "role" } },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data.rows[0].reason).toBe("ROLE_NOT_ALLOWED");
  });

  it("confirm without parse -> IMPORT_INVALID_PHASE", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/upload-url`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
      payload: {
        filename: "team.csv",
        contentType: "text/csv",
        byteSize: 40,
        source: IMPORT_SOURCE_TEAM_MEMBERS_CSV,
      },
    });
    const batchId = created.json().data.batchId as string;
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/imports/${batchId}/confirm`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
      payload: { mapping: { email: "email" } },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe(ErrorCode.IMPORT_INVALID_PHASE);
  });
});
