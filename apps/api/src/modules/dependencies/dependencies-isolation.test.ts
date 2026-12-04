import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { DependencyType, OrgRole, TaskPriority } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import type {
  DependenciesRepository,
  DependencyRecord,
  GanttTaskRecord,
  MemberRef,
  ProjectRef,
  TaskRef,
} from "./dependencies.repository.js";
import { registerDependencyRoutes } from "./dependencies.routes.js";
import { DependenciesService } from "./dependencies.service.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const ADMIN_A = "00000000-0000-4000-8000-000000000002";
const MEMBER_A = "00000000-0000-4000-8000-000000000003";
const ADMIN_B = "00000000-0000-4000-8000-000000000004";
const CLIENT_A = "00000000-0000-4000-8000-000000000007";
const PROJECT_A1 = "00000000-0000-4000-8000-000000000021";
const PROJECT_A2 = "00000000-0000-4000-8000-000000000023";
const PROJECT_B = "00000000-0000-4000-8000-000000000022";
const TASK_A1 = "00000000-0000-4000-8000-000000000041";
const TASK_A1B = "00000000-0000-4000-8000-000000000044";
const TASK_A2 = "00000000-0000-4000-8000-000000000043";
const TASK_B = "00000000-0000-4000-8000-000000000042";
const DEP_A = "00000000-0000-4000-8000-0000000000d1";
const DEP_B = "00000000-0000-4000-8000-0000000000d2";
const NOW = new Date("2026-09-23T12:00:00.000Z");

class Store implements AuthRepository, OrgRepository, DependenciesRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  projects: ProjectRef[] = [];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [];
  tasks: (TaskRef & Partial<GanttTaskRecord>)[] = [];
  deps: DependencyRecord[] = [];
  seq = 90;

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
    return (
      this.tasks.find(
        (row) => row.id === taskId && row.orgId === orgId && row.projectId === projectId && !row.deletedAt,
      ) ?? null
    );
  }
  async findTaskInOrg(orgId: string, taskId: string) {
    return this.tasks.find((row) => row.id === taskId && row.orgId === orgId && !row.deletedAt) ?? null;
  }
  async listGanttTasks(orgId: string, projectId: string): Promise<GanttTaskRecord[]> {
    return this.tasks
      .filter((row) => row.orgId === orgId && row.projectId === projectId && !row.deletedAt)
      .map((row) => ({
        id: row.id,
        orgId: row.orgId,
        projectId: row.projectId,
        stageId: row.stageId ?? "list",
        parentTaskId: row.parentTaskId ?? null,
        number: row.number ?? 1,
        title: row.title ?? "t",
        priority: (row.priority ?? "none") as TaskPriority,
        position: row.position ?? 0,
        assigneeUserIds: row.assigneeUserIds ?? [],
        createdByUserId: row.createdByUserId ?? null,
        dueDate: row.dueDate ?? null,
        startDate: row.startDate ?? null,
        completedAt: row.completedAt ?? null,
        createdAt: row.createdAt ?? NOW,
        updatedAt: row.updatedAt ?? NOW,
      }));
  }
  async listProjectDependencies(orgId: string, projectId: string) {
    const ids = new Set(
      this.tasks.filter((t) => t.orgId === orgId && t.projectId === projectId && !t.deletedAt).map((t) => t.id),
    );
    return this.deps.filter(
      (d) => d.orgId === orgId && ids.has(d.predecessorId) && ids.has(d.successorId),
    );
  }
  async findDependency(orgId: string, projectId: string, dependencyId: string) {
    const row = this.deps.find((d) => d.id === dependencyId && d.orgId === orgId);
    if (!row) {
      return null;
    }
    const pred = this.tasks.find((t) => t.id === row.predecessorId);
    const succ = this.tasks.find((t) => t.id === row.successorId);
    if (!pred || !succ || pred.projectId !== projectId || succ.projectId !== projectId) {
      return null;
    }
    return row;
  }
  async createDependency(input: {
    orgId: string;
    predecessorId: string;
    successorId: string;
  }): Promise<DependencyRecord> {
    this.seq += 1;
    const row: DependencyRecord = {
      id: `00000000-0000-4000-8000-0000000000${this.seq}`,
      orgId: input.orgId,
      predecessorId: input.predecessorId,
      successorId: input.successorId,
      type: "finish_to_start" as DependencyType,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.deps.push(row);
    return row;
  }
  async deleteDependency(orgId: string, dependencyId: string) {
    const idx = this.deps.findIndex((d) => d.id === dependencyId && d.orgId === orgId);
    if (idx < 0) {
      return false;
    }
    this.deps.splice(idx, 1);
    return true;
  }
}

function seedUser(
  id: string,
  email: string,
  name: string,
  orgId: string,
  role: OrgRole,
): AuthUserRecord {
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
    { orgId: ORG_A, projectId: PROJECT_A2, userId: MEMBER_A, role: "member" },
  );
  store.tasks.push(
    { id: TASK_A1, orgId: ORG_A, projectId: PROJECT_A1, deletedAt: null, title: "A1", number: 1 },
    { id: TASK_A1B, orgId: ORG_A, projectId: PROJECT_A1, deletedAt: null, title: "A1b", number: 2 },
    { id: TASK_A2, orgId: ORG_A, projectId: PROJECT_A2, deletedAt: null, title: "A2", number: 1 },
    { id: TASK_B, orgId: ORG_B, projectId: PROJECT_B, deletedAt: null, title: "B", number: 1 },
  );
  store.deps.push(
    {
      id: DEP_A,
      orgId: ORG_A,
      predecessorId: TASK_A1,
      successorId: TASK_A1B,
      type: "finish_to_start",
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: DEP_B,
      orgId: ORG_B,
      predecessorId: TASK_B,
      successorId: TASK_B,
      type: "finish_to_start",
      createdAt: NOW,
      updatedAt: NOW,
    },
  );

  const jwt = createJwtSigner("deps-isolation-secret", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerDependencyRoutes(app, new DependenciesService(store, { now: () => NOW }), guards);
  const tokenFor = async (user: AuthUserRecord) =>
    jwt.signAccessToken({
      sub: user.id,
      orgId: user.orgs[0].orgId,
      isPlatformSuperAdmin: false,
    });
  return { app, store, tokenFor, adminA, memberA, clientA, adminB };
}

describe("dependencies isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    await harness.app.close();
  });

  it("rejects Org A reading Org B gantt", async () => {
    harness = await createHarness();
    const access = await harness.tokenFor(harness.adminA);
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_B}/projects/${PROJECT_B}/gantt`,
      headers: { authorization: `Bearer ${access}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe(ErrorCode.ORG_ID_MISMATCH);
  });

  it("rejects guessing Org B dependency id from Org A", async () => {
    harness = await createHarness();
    const access = await harness.tokenFor(harness.adminA);
    const res = await harness.app.inject({
      method: "DELETE",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/dependencies/${DEP_B}`,
      headers: { authorization: `Bearer ${access}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe(ErrorCode.DEPENDENCY_NOT_FOUND);
  });

  it("rejects cross-project dependency within same org", async () => {
    harness = await createHarness();
    const access = await harness.tokenFor(harness.adminA);
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/dependencies`,
      headers: { authorization: `Bearer ${access}` },
      payload: { predecessorId: TASK_A1, successorId: TASK_A2 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe(ErrorCode.DEPENDENCY_CROSS_PROJECT);
  });

  it("rejects cross-org task ids in create body", async () => {
    harness = await createHarness();
    const access = await harness.tokenFor(harness.adminA);
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/dependencies`,
      headers: { authorization: `Bearer ${access}` },
      payload: { predecessorId: TASK_A1, successorId: TASK_B },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe(ErrorCode.TASK_NOT_FOUND);
  });

  it("rejects client creating a dependency", async () => {
    harness = await createHarness();
    const access = await harness.tokenFor(harness.clientA);
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/dependencies`,
      headers: { authorization: `Bearer ${access}` },
      payload: { predecessorId: TASK_A1, successorId: TASK_A1B },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe(ErrorCode.AUTH_FORBIDDEN);
  });

  it("allows client to GET gantt (read-only)", async () => {
    harness = await createHarness();
    const access = await harness.tokenFor(harness.clientA);
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/gantt`,
      headers: { authorization: `Bearer ${access}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.dependencies).toHaveLength(1);
    expect(res.json().data.tasks.length).toBeGreaterThan(0);
  });

  it("rejects cycle A->B when B->A already exists", async () => {
    harness = await createHarness();
    const access = await harness.tokenFor(harness.memberA);
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/dependencies`,
      headers: { authorization: `Bearer ${access}` },
      payload: { predecessorId: TASK_A1B, successorId: TASK_A1 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe(ErrorCode.DEPENDENCY_CYCLE);
  });

  it("rejects self dependency", async () => {
    harness = await createHarness();
    const access = await harness.tokenFor(harness.memberA);
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/projects/${PROJECT_A1}/dependencies`,
      headers: { authorization: `Bearer ${access}` },
      payload: { predecessorId: TASK_A1, successorId: TASK_A1 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe(ErrorCode.DEPENDENCY_SELF_NOT_ALLOWED);
  });
});
