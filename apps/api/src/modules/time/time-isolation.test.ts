import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole, TimeEntrySource } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import type { MemberRef, ProjectRef, TaskRef, TimeEntryRecord, TimeRepository } from "./time.repository.js";
import { registerTimeRoutes } from "./time.routes.js";
import { TimeService } from "./time.service.js";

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
const ENTRY_A = "00000000-0000-4000-8000-0000000000a1";
const ENTRY_B = "00000000-0000-4000-8000-0000000000b1";
const NOW = new Date("2026-09-16T12:00:00.000Z");

class Store implements AuthRepository, OrgRepository, TimeRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  projects: ProjectRef[] = [];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [];
  tasks: TaskRef[] = [];
  entries: TimeEntryRecord[] = [];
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
    return this.tasks.find((row) => row.id === taskId && row.orgId === orgId && row.projectId === projectId) ?? null;
  }
  async findRunningTimer(orgId: string, userId: string) {
    return this.entries.find((row) => row.orgId === orgId && row.userId === userId && row.endedAt === null) ?? null;
  }
  async findTimeEntry(orgId: string, taskId: string, entryId: string) {
    return this.entries.find((row) => row.id === entryId && row.orgId === orgId && row.taskId === taskId) ?? null;
  }
  async listTaskEntries(orgId: string, taskId: string) {
    return this.entries.filter((row) => row.orgId === orgId && row.taskId === taskId);
  }
  async listProjectEntries(orgId: string, projectId: string, userId?: string) {
    return this.entries.filter(
      (row) => row.orgId === orgId && row.projectId === projectId && (!userId || row.userId === userId),
    );
  }
  async createRunningTimer(input: {
    orgId: string;
    projectId: string;
    taskId: string;
    userId: string;
    startedAt: Date;
    billable: boolean;
  }) {
    return this.push({
      ...input,
      endedAt: null,
      durationSeconds: null,
      source: "timer",
    });
  }
  async stopRunningTimer(input: { orgId: string; userId: string; endedAt: Date; durationSeconds: number }) {
    const row = await this.findRunningTimer(input.orgId, input.userId);
    if (!row) {
      return null;
    }
    row.endedAt = input.endedAt;
    row.durationSeconds = input.durationSeconds;
    return row;
  }
  async createManualEntry(input: {
    orgId: string;
    projectId: string;
    taskId: string;
    userId: string;
    startedAt: Date;
    endedAt: Date;
    durationSeconds: number;
    billable: boolean;
  }) {
    return this.push({ ...input, source: "manual" });
  }
  async deleteTimeEntry(orgId: string, taskId: string, entryId: string) {
    const index = this.entries.findIndex(
      (row) => row.id === entryId && row.orgId === orgId && row.taskId === taskId,
    );
    if (index < 0) {
      return false;
    }
    this.entries.splice(index, 1);
    return true;
  }

  push(input: {
    id?: string;
    orgId: string;
    projectId: string;
    taskId: string;
    userId: string;
    startedAt: Date;
    endedAt: Date | null;
    durationSeconds: number | null;
    billable: boolean;
    source: TimeEntrySource;
  }): TimeEntryRecord {
    const row: TimeEntryRecord = {
      id: input.id ?? `00000000-0000-4000-8000-0000000000${this.seq++}`,
      orgId: input.orgId,
      projectId: input.projectId,
      taskId: input.taskId,
      userId: input.userId,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      durationSeconds: input.durationSeconds,
      billable: input.billable,
      source: input.source,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.entries.push(row);
    return row;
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
  store.push({
    id: ENTRY_A,
    orgId: ORG_A,
    projectId: PROJECT_A1,
    taskId: TASK_A,
    userId: MEMBER_A,
    startedAt: new Date("2026-09-16T09:00:00.000Z"),
    endedAt: new Date("2026-09-16T09:30:00.000Z"),
    durationSeconds: 1800,
    billable: true,
    source: "manual",
  });
  store.push({
    id: ENTRY_B,
    orgId: ORG_B,
    projectId: PROJECT_B,
    taskId: TASK_B,
    userId: ADMIN_B,
    startedAt: new Date("2026-09-16T09:00:00.000Z"),
    endedAt: null,
    durationSeconds: null,
    billable: true,
    source: "timer",
  });

  const jwt = createJwtSigner("time-isolation-secret", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerTimeRoutes(app, new TimeService(store, { now: () => NOW }), guards);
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

function taskEntriesUrl(orgId: string, projectId: string, taskId: string, entryId?: string) {
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/time-entries`;
  return entryId ? `${base}/${entryId}` : base;
}

function startUrl(orgId: string, projectId: string, taskId: string) {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/timer/start`;
}

function projectEntriesUrl(orgId: string, projectId: string) {
  return `/api/v1/orgs/${orgId}/projects/${projectId}/time-entries`;
}

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || !("error" in body)) {
    return undefined;
  }
  return (body as { error?: { code?: string } }).error?.code;
}

describe("time tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  it("returns 404 when Org A lists time using Org B's task id", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: taskEntriesUrl(ORG_A, PROJECT_A1, TASK_B),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
    expect(JSON.stringify(res.json())).not.toContain("Globex");
    expect(JSON.stringify(res.json())).not.toContain(ENTRY_B);
  });

  it("does not leak Globex time entries on an Acme task list", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: taskEntriesUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.stringify(res.json());
    expect(body).toContain(ENTRY_A);
    expect(body).not.toContain(ENTRY_B);
  });

  it("returns 404 when Org A starts a timer on Org B's task id under Acme", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: startUrl(ORG_A, PROJECT_A1, TASK_B),
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_A,
        "content-type": "application/json",
      },
      payload: {},
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
  });

  it("rejects Org A using Org B path/header to read Globex time", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: taskEntriesUrl(ORG_B, PROJECT_B, TASK_B),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_B },
    });
    expect(res.statusCode).toBe(403);
    expect([ErrorCode.ORG_ACCESS_DENIED, ErrorCode.ORG_ID_MISMATCH]).toContain(errorCode(res.json()));
    expect(JSON.stringify(res.json())).not.toContain(ENTRY_B);
  });

  it("returns 404 when Org A deletes Org B's entry id under an Acme task", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "DELETE",
      url: taskEntriesUrl(ORG_A, PROJECT_A1, TASK_A, ENTRY_B),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TIME_ENTRY_NOT_FOUND);
  });

  it("hides an unassigned project from an org member", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: projectEntriesUrl(ORG_A, PROJECT_A2),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
  });

  it("lets a client list everyone's time on a visible task but forbids start", async () => {
    harness = await createHarness();
    const listed = await harness.app.inject({
      method: "GET",
      url: taskEntriesUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(listed.statusCode).toBe(200);
    expect(JSON.stringify(listed.json())).toContain(ENTRY_A);

    const started = await harness.app.inject({
      method: "POST",
      url: startUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: {
        authorization: `Bearer ${harness.tokenClient}`,
        "content-type": "application/json",
      },
      payload: {},
    });
    expect(started.statusCode).toBe(403);
    expect(errorCode(started.json())).toBe(ErrorCode.AUTH_FORBIDDEN);
  });

  it("does not return Globex's running timer on Acme GET /timer", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/timer`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { timer: unknown } }).data.timer).toBeNull();
    expect(JSON.stringify(res.json())).not.toContain(ENTRY_B);
  });

  it("returns 400 VALIDATION_ERROR for a malformed manual range", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: taskEntriesUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "content-type": "application/json",
      },
      payload: { startedAt: "not-a-date", endedAt: "2026-09-16T10:00:00.000Z" },
    });
    expect(res.statusCode).toBe(400);
    expect(errorCode(res.json())).toBe(ErrorCode.VALIDATION_ERROR);
  });
});
