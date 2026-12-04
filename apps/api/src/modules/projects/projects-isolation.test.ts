import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import { registerProjectRoutes } from "./projects.routes.js";
import { ProjectsService } from "./projects.service.js";
import type {
  OrgMemberRef,
  ProjectMemberRecord,
  ProjectRecord,
  ProjectsRepository,
} from "./projects.repository.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const ADMIN_A = "00000000-0000-4000-8000-000000000002";
const MEMBER_A = "00000000-0000-4000-8000-000000000003";
const ADMIN_B = "00000000-0000-4000-8000-000000000004";
const CLIENT_A = "00000000-0000-4000-8000-000000000006";
const PROJECT_A1 = "00000000-0000-4000-8000-000000000021";
const PROJECT_A2 = "00000000-0000-4000-8000-000000000023";
const PROJECT_B = "00000000-0000-4000-8000-000000000022";
const NOW = new Date("2026-09-14T12:00:00.000Z");

class ProjectIsolationStore implements AuthRepository, OrgRepository, ProjectsRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  projects: ProjectRecord[] = [];
  projectMembers: ProjectMemberRecord[] = [];
  categories: {
    id: string;
    orgId: string;
    name: string;
    color: string;
    createdAt: Date;
    updatedAt: Date;
  }[] = [];
  statuses: {
    id: string;
    orgId: string;
    name: string;
    position: number;
    createdAt: Date;
    updatedAt: Date;
  }[] = [];
  private projectSeq = 50;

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
    return this.orgs.filter((org) => ids.includes(org.id) && !org.deletedAt);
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

  async listProjectsByOrg(orgId: string) {
    return this.projects.filter((row) => row.orgId === orgId && !row.deletedAt);
  }
  async listProjectsForUser(orgId: string, userId: string) {
    const ids = new Set(
      this.projectMembers
        .filter((row) => row.orgId === orgId && row.userId === userId)
        .map((row) => row.projectId),
    );
    return this.projects.filter((row) => row.orgId === orgId && !row.deletedAt && ids.has(row.id));
  }
  async findProject(orgId: string, projectId: string) {
    return (
      this.projects.find((row) => row.id === projectId && row.orgId === orgId && !row.deletedAt) ?? null
    );
  }
  async createProject(input: {
    orgId: string;
    name: string;
    description: string;
    creatorUserId: string;
    creatorRole: OrgRole;
  }) {
    this.projectSeq += 1;
    const project: ProjectRecord = {
      id: `00000000-0000-4000-8000-0000000000${this.projectSeq}`,
      orgId: input.orgId,
      name: input.name,
      description: input.description,
      managerUserId: null,
      categoryId: null,
      statusId: null,
      startDate: null,
      endDate: null,
      manager: null,
      category: null,
      status: null,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    };
    this.projects.push(project);
    const user = this.users.find((row) => row.id === input.creatorUserId);
    this.projectMembers.push({
      orgId: input.orgId,
      projectId: project.id,
      userId: input.creatorUserId,
      role: input.creatorRole,
      email: user?.email ?? "",
      name: user?.name ?? "",
    });
    return project;
  }
  async updateProject(input: {
    orgId: string;
    projectId: string;
    name?: string;
    description?: string;
    managerUserId?: string | null;
    categoryId?: string | null;
    statusId?: string | null;
    startDate?: string | null;
    endDate?: string | null;
  }) {
    const project = await this.findProject(input.orgId, input.projectId);
    if (!project) {
      return null;
    }
    if (input.name !== undefined) {
      project.name = input.name;
    }
    if (input.description !== undefined) {
      project.description = input.description;
    }
    if (input.managerUserId !== undefined) {
      project.managerUserId = input.managerUserId;
    }
    if (input.categoryId !== undefined) {
      project.categoryId = input.categoryId;
    }
    if (input.statusId !== undefined) {
      project.statusId = input.statusId;
    }
    if (input.startDate !== undefined) {
      project.startDate = input.startDate ? new Date(`${input.startDate}T00:00:00.000Z`) : null;
    }
    if (input.endDate !== undefined) {
      project.endDate = input.endDate ? new Date(`${input.endDate}T00:00:00.000Z`) : null;
    }
    project.updatedAt = NOW;
    return project;
  }
  async listProjectMembers(orgId: string, projectId: string) {
    return this.projectMembers.filter((row) => row.orgId === orgId && row.projectId === projectId);
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
    return (
      this.projectMembers.find(
        (row) => row.orgId === orgId && row.projectId === projectId && row.userId === userId,
      ) ?? null
    );
  }
  async addProjectMember(input: { orgId: string; projectId: string; userId: string; role: OrgRole }) {
    const user = this.users.find((row) => row.id === input.userId);
    const row: ProjectMemberRecord = {
      ...input,
      email: user?.email ?? "",
      name: user?.name ?? "",
    };
    this.projectMembers.push(row);
    return row;
  }
  async removeProjectMember(orgId: string, projectId: string, userId: string) {
    const index = this.projectMembers.findIndex(
      (row) => row.orgId === orgId && row.projectId === projectId && row.userId === userId,
    );
    if (index === -1) {
      return false;
    }
    this.projectMembers.splice(index, 1);
    const project = await this.findProject(orgId, projectId);
    if (project?.managerUserId === userId) {
      project.managerUserId = null;
      project.manager = null;
    }
    return true;
  }
  async findOrgMember(orgId: string, userId: string): Promise<OrgMemberRef | null> {
    return this.findMember(orgId, userId);
  }
  async listCategories(orgId: string) {
    return this.categories.filter((row) => row.orgId === orgId);
  }
  async findCategory(orgId: string, categoryId: string) {
    return this.categories.find((row) => row.orgId === orgId && row.id === categoryId) ?? null;
  }
  async findCategoryByName(orgId: string, name: string) {
    return this.categories.find((row) => row.orgId === orgId && row.name === name) ?? null;
  }
  async createCategory(input: { orgId: string; name: string; color: string }) {
    this.projectSeq += 1;
    const row = {
      id: `cat-${this.projectSeq}`,
      orgId: input.orgId,
      name: input.name,
      color: input.color,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.categories.push(row);
    return row;
  }
  async listStatuses(orgId: string) {
    return this.statuses.filter((row) => row.orgId === orgId);
  }
  async findStatus(orgId: string, statusId: string) {
    return this.statuses.find((row) => row.orgId === orgId && row.id === statusId) ?? null;
  }
  async findStatusByName(orgId: string, name: string) {
    return this.statuses.find((row) => row.orgId === orgId && row.name === name) ?? null;
  }
  async createStatus(input: { orgId: string; name: string }) {
    this.projectSeq += 1;
    const row = {
      id: `st-${this.projectSeq}`,
      orgId: input.orgId,
      name: input.name,
      position: this.statuses.filter((s) => s.orgId === input.orgId).length,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.statuses.push(row);
    return row;
  }
}

function seedUser(input: {
  id: string;
  email: string;
  name: string;
  orgs: { orgId: string; role: OrgRole }[];
}): AuthUserRecord {
  return {
    id: input.id,
    email: input.email,
    name: input.name,
    timezone: "UTC",
    passwordHash: "hashed",
    deletedAt: null,
    isPlatformSuperAdmin: false,
    orgs: input.orgs,
  };
}

function seedProject(id: string, orgId: string, name: string): ProjectRecord {
  return {
    id,
    orgId,
    name,
    description: "",
    managerUserId: null,
    categoryId: null,
    statusId: null,
    startDate: null,
    endDate: null,
    manager: null,
    category: null,
    status: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

async function createHarness() {
  const store = new ProjectIsolationStore();
  store.orgs.push(
    { id: ORG_A, name: "Acme", slug: "acme", deletedAt: null },
    { id: ORG_B, name: "Globex", slug: "globex", deletedAt: null },
  );

  const adminA = seedUser({
    id: ADMIN_A,
    email: "admin-a@acme.example",
    name: "Acme Admin",
    orgs: [{ orgId: ORG_A, role: "admin" }],
  });
  const memberA = seedUser({
    id: MEMBER_A,
    email: "member-a@acme.example",
    name: "Acme Member",
    orgs: [{ orgId: ORG_A, role: "member" }],
  });
  const clientA = seedUser({
    id: CLIENT_A,
    email: "client-a@acme.example",
    name: "Acme Client",
    orgs: [{ orgId: ORG_A, role: "client" }],
  });
  const adminB = seedUser({
    id: ADMIN_B,
    email: "admin-b@globex.example",
    name: "Globex Admin",
    orgs: [{ orgId: ORG_B, role: "admin" }],
  });
  store.users.push(adminA, memberA, clientA, adminB);
  store.members.push(
    { orgId: ORG_A, userId: ADMIN_A, role: "admin", email: adminA.email, name: adminA.name, disabledAt: null },
    { orgId: ORG_A, userId: MEMBER_A, role: "member", email: memberA.email, name: memberA.name, disabledAt: null },
    { orgId: ORG_A, userId: CLIENT_A, role: "client", email: clientA.email, name: clientA.name, disabledAt: null },
    { orgId: ORG_B, userId: ADMIN_B, role: "admin", email: adminB.email, name: adminB.name, disabledAt: null },
  );
  store.projects.push(
    seedProject(PROJECT_A1, ORG_A, "Alpha"),
    seedProject(PROJECT_A2, ORG_A, "Beta"),
    seedProject(PROJECT_B, ORG_B, "Globex Work"),
  );
  store.projectMembers.push(
    {
      orgId: ORG_A,
      projectId: PROJECT_A1,
      userId: MEMBER_A,
      role: "member",
      email: memberA.email,
      name: memberA.name,
    },
    {
      orgId: ORG_A,
      projectId: PROJECT_A1,
      userId: ADMIN_A,
      role: "admin",
      email: adminA.email,
      name: adminA.name,
    },
    {
      orgId: ORG_B,
      projectId: PROJECT_B,
      userId: ADMIN_B,
      role: "admin",
      email: adminB.email,
      name: adminB.name,
    },
  );

  const jwt = createJwtSigner("projects-isolation-secret", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerProjectRoutes(app, new ProjectsService(store), guards);

  const token = async (user: AuthUserRecord) =>
    jwt.signAccessToken({
      sub: user.id,
      orgId: user.orgs.length === 1 ? user.orgs[0].orgId : null,
      isPlatformSuperAdmin: false,
    });

  return {
    app,
    store,
    tokenA: await token(adminA),
    tokenMember: await token(memberA),
    tokenClient: await token(clientA),
    tokenB: await token(adminB),
  };
}

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || !("error" in body)) {
    return undefined;
  }
  return (body as { error?: { code?: string } }).error?.code;
}

describe("project tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  it("returns 404 when Org A admin guesses Org B's project id under Acme context", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_B}`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
    expect(JSON.stringify(res.json())).not.toContain("Globex");
  });

  it("rejects Org A admin using Org B path/header for GET and PATCH", async () => {
    harness = await createHarness();
    const getRes = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_B },
    });
    expect(getRes.statusCode).toBe(403);
    expect([ErrorCode.ORG_ACCESS_DENIED, ErrorCode.ORG_ID_MISMATCH]).toContain(errorCode(getRes.json()));

    const patchRes = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}`,
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_B,
        "content-type": "application/json",
      },
      payload: { name: "Stolen" },
    });
    expect(patchRes.statusCode).toBe(403);
    expect([ErrorCode.ORG_ACCESS_DENIED, ErrorCode.ORG_ID_MISMATCH]).toContain(errorCode(patchRes.json()));
    expect(JSON.stringify(patchRes.json())).not.toContain("Globex");
  });

  it("returns 404 when Org A admin patches Org B's project id under Acme context", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_B}`,
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_A,
        "content-type": "application/json",
      },
      payload: { name: "Stolen" },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
    expect(JSON.stringify(res.json())).not.toContain("Globex");
  });

  it("lets admin list all org projects but member only memberships", async () => {
    harness = await createHarness();
    const asAdmin = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(asAdmin.statusCode).toBe(200);
    const adminIds = (
      asAdmin.json() as { data: { projects: { id: string }[] } }
    ).data.projects.map((row) => row.id);
    expect(adminIds.sort()).toEqual([PROJECT_A1, PROJECT_A2].sort());

    const asMember = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects`,
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(asMember.statusCode).toBe(200);
    const memberIds = (
      asMember.json() as { data: { projects: { id: string }[] } }
    ).data.projects.map((row) => row.id);
    expect(memberIds).toEqual([PROJECT_A1]);
  });

  it("returns 404 when a member fetches a project they are not on", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A2}`,
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);

    const members = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A2}/members`,
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(members.statusCode).toBe(404);
    expect(errorCode(members.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
  });

  it("forbids members and clients from creating, patching, adding, or removing", async () => {
    harness = await createHarness();
    const create = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects`,
      headers: { authorization: `Bearer ${harness.tokenMember}`, "content-type": "application/json" },
      payload: { name: "Should fail" },
    });
    expect(create.statusCode).toBe(403);
    expect(errorCode(create.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const patch = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}`,
      headers: { authorization: `Bearer ${harness.tokenClient}`, "content-type": "application/json" },
      payload: { name: "Nope" },
    });
    expect(patch.statusCode).toBe(403);
    expect(errorCode(patch.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const add = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/members`,
      headers: { authorization: `Bearer ${harness.tokenMember}`, "content-type": "application/json" },
      payload: { userId: CLIENT_A },
    });
    expect(add.statusCode).toBe(403);
    expect(errorCode(add.json())).toBe(ErrorCode.AUTH_FORBIDDEN);

    const remove = await harness.app.inject({
      method: "DELETE",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/members/${ADMIN_A}`,
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(remove.statusCode).toBe(403);
    expect(errorCode(remove.json())).toBe(ErrorCode.AUTH_FORBIDDEN);
  });

  it("rejects adding a Globex user onto an Acme project", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/members`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "content-type": "application/json" },
      payload: { userId: ADMIN_B },
    });
    expect(res.statusCode).toBe(403);
    expect(errorCode(res.json())).toBe(ErrorCode.USER_NOT_ORG_MEMBER);
  });

  it("creates, patches, adds, and removes a project member for an admin", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "content-type": "application/json" },
      payload: { name: "Gamma", description: "New" },
    });
    expect(created.statusCode).toBe(201);
    const projectId = (created.json() as { data: { id: string } }).data.id;

    const patched = await harness.app.inject({
      method: "PATCH",
      url: `/api/v1/orgs/${ORG_A}/projects/${projectId}`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "content-type": "application/json" },
      payload: { name: "Gamma 2" },
    });
    expect(patched.statusCode).toBe(200);
    expect((patched.json() as { data: { name: string } }).data.name).toBe("Gamma 2");

    const added = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${projectId}/members`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "content-type": "application/json" },
      payload: { userId: CLIENT_A },
    });
    expect(added.statusCode).toBe(201);
    expect((added.json() as { data: { role: string } }).data.role).toBe("client");

    const removed = await harness.app.inject({
      method: "DELETE",
      url: `/api/v1/orgs/${ORG_A}/projects/${projectId}/members/${CLIENT_A}`,
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(removed.statusCode).toBe(200);
  });
});
