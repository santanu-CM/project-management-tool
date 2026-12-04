import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { NotificationType } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import type {
  CreateNotificationInput,
  NotificationPayload,
  NotificationRecord,
  NotificationsRepository,
} from "./notifications.repository.js";
import { registerNotificationRoutes } from "./notifications.routes.js";
import { NotificationsService } from "./notifications.service.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const ADMIN_A = "00000000-0000-4000-8000-000000000002";
const MEMBER_A = "00000000-0000-4000-8000-000000000003";
const ADMIN_B = "00000000-0000-4000-8000-000000000004";
const NOTIF_A = "00000000-0000-4000-8000-0000000000a1";
const NOTIF_B = "00000000-0000-4000-8000-0000000000b1";
const NOTIF_A2 = "00000000-0000-4000-8000-0000000000a2";
const NOW = new Date("2026-09-23T12:00:00.000Z");

const payloadA: NotificationPayload = {
  taskId: "00000000-0000-4000-8000-000000000041",
  projectId: "00000000-0000-4000-8000-000000000021",
  title: "Acme task",
  projectName: "Acme Project",
};

class Store implements AuthRepository, OrgRepository, NotificationsRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  notifications: NotificationRecord[] = [];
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

  async create(input: CreateNotificationInput) {
    const row: NotificationRecord = {
      id: `00000000-0000-4000-8000-0000000000${String(this.seq++).padStart(2, "0")}`,
      orgId: input.orgId,
      userId: input.userId,
      type: input.type,
      payload: input.payload,
      readAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.notifications.push(row);
    return row;
  }

  async listForUser(orgId: string, userId: string, limit: number) {
    return this.notifications
      .filter((row) => row.orgId === orgId && row.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }

  async countUnread(orgId: string, userId: string) {
    return this.notifications.filter(
      (row) => row.orgId === orgId && row.userId === userId && row.readAt === null,
    ).length;
  }

  async markRead(orgId: string, userId: string, id: string, readAt: Date) {
    const row = this.notifications.find(
      (n) => n.id === id && n.orgId === orgId && n.userId === userId,
    );
    if (!row) {
      return null;
    }
    if (!row.readAt) {
      row.readAt = readAt;
      row.updatedAt = readAt;
    }
    return row;
  }

  async markAllRead(orgId: string, userId: string, readAt: Date) {
    let count = 0;
    for (const row of this.notifications) {
      if (row.orgId === orgId && row.userId === userId && row.readAt === null) {
        row.readAt = readAt;
        row.updatedAt = readAt;
        count += 1;
      }
    }
    return count;
  }
}

function seedUser(id: string, email: string, name: string, orgId: string, role: "admin" | "member"): AuthUserRecord {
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

function seedNotif(
  id: string,
  orgId: string,
  userId: string,
  type: NotificationType = "task_assigned",
): NotificationRecord {
  return {
    id,
    orgId,
    userId,
    type,
    payload: payloadA,
    readAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

async function createHarness() {
  const store = new Store();
  const adminA = seedUser(ADMIN_A, "admin-a@acme.example", "Admin A", ORG_A, "admin");
  const memberA = seedUser(MEMBER_A, "member-a@acme.example", "Member A", ORG_A, "member");
  const adminB = seedUser(ADMIN_B, "admin-b@globex.example", "Admin B", ORG_B, "admin");
  store.users.push(adminA, memberA, adminB);
  store.orgs.push(
    { id: ORG_A, name: "Acme", slug: "acme", deletedAt: null },
    { id: ORG_B, name: "Globex", slug: "globex", deletedAt: null },
  );
  store.members.push(
    { orgId: ORG_A, userId: ADMIN_A, role: "admin", email: adminA.email, name: adminA.name, disabledAt: null },
    { orgId: ORG_A, userId: MEMBER_A, role: "member", email: memberA.email, name: memberA.name, disabledAt: null },
    { orgId: ORG_B, userId: ADMIN_B, role: "admin", email: adminB.email, name: adminB.name, disabledAt: null },
  );
  store.notifications.push(
    seedNotif(NOTIF_A, ORG_A, ADMIN_A),
    seedNotif(NOTIF_A2, ORG_A, MEMBER_A),
    seedNotif(NOTIF_B, ORG_B, ADMIN_B),
  );

  const jwt = createJwtSigner("test-secret-at-least-32-chars-long!!", "1h", "2m");
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  const service = new NotificationsService(store, { now: () => NOW });
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  await registerNotificationRoutes(app, service, guards);
  await app.ready();

  const token = async (user: AuthUserRecord) =>
    jwt.signAccessToken({
      sub: user.id,
      orgId: user.orgs[0].orgId,
      isPlatformSuperAdmin: false,
    });

  return {
    app,
    store,
    tokenA: await token(adminA),
    tokenMember: await token(memberA),
    tokenB: await token(adminB),
  };
}

function errorCode(body: unknown): string | undefined {
  return (body as { error?: { code?: string } }).error?.code;
}

describe("notifications API", () => {
  let harness: Awaited<ReturnType<typeof createHarness>> | undefined;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
      harness = undefined;
    }
  });

  it("lists only the caller's notifications in the org", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/notifications`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { notifications: { id: string; userId: string }[] } };
    expect(body.data.notifications).toHaveLength(1);
    expect(body.data.notifications[0].id).toBe(NOTIF_A);
    expect(body.data.notifications[0].userId).toBe(ADMIN_A);
  });

  it("returns unread count for the caller only", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/notifications/unread-count`,
      headers: { authorization: `Bearer ${harness.tokenMember}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { count: number } }).data.count).toBe(1);
  });

  it("marks one notification read", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/notifications/${NOTIF_A}/read`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { readAt: string | null } }).data.readAt).toBe(NOW.toISOString());
  });

  it("marks all unread as read", async () => {
    harness = await createHarness();
    await harness.store.create({
      orgId: ORG_A,
      userId: ADMIN_A,
      type: "due_date",
      payload: { ...payloadA, kind: "due_today", dueDate: "2026-09-23" },
    });
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/notifications/read-all`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { updated: number } }).data.updated).toBe(2);
  });
});

describe("notifications tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>> | undefined;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
      harness = undefined;
    }
  });

  it("does not return Org B notifications when listing as Org A", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/notifications`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    const body = res.json() as { data: { notifications: { id: string }[] } };
    expect(body.data.notifications.some((n) => n.id === NOTIF_B)).toBe(false);
    expect(JSON.stringify(body)).not.toContain("Globex");
  });

  it("returns 404 when Org A tries to mark Org B notification read by id", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: `/api/v1/orgs/${ORG_A}/notifications/${NOTIF_B}/read`,
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.NOTIFICATION_NOT_FOUND);
  });

  it("rejects Org B token against Org A path", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/notifications`,
      headers: { authorization: `Bearer ${harness.tokenB}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(403);
    expect(errorCode(res.json())).toBe(ErrorCode.ORG_ID_MISMATCH);
  });

  it("does not let member see admin's notifications in same org", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: `/api/v1/orgs/${ORG_A}/notifications`,
      headers: { authorization: `Bearer ${harness.tokenMember}`, "x-org-id": ORG_A },
    });
    const body = res.json() as { data: { notifications: { id: string }[] } };
    expect(body.data.notifications).toHaveLength(1);
    expect(body.data.notifications[0].id).toBe(NOTIF_A2);
  });
});
