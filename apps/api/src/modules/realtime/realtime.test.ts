import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import { registerRealtimeRoutes } from "./realtime.routes.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const USER_A = "00000000-0000-4000-8000-000000000002";
const SUPER = "00000000-0000-4000-8000-000000000001";

class Store implements AuthRepository, OrgRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];

  async findUserByEmail() {
    return null;
  }
  async findUserById(id: string) {
    return this.users.find((u) => u.id === id) ?? null;
  }
  async createRefreshToken() {}
  async findRefreshTokenByHash() {
    return null;
  }
  async rotateRefreshToken() {}
  async revokeRefreshToken() {}
  async createPasswordResetToken() {}
  async findPasswordResetByHash() {
    return null;
  }
  async completePasswordReset() {}
  async findOrgById(id: string) {
    return this.orgs.find((o) => o.id === id) ?? null;
  }
  async findOrgBySlug() {
    return null;
  }
  async listOrgsByIds() {
    return [];
  }
  async listMembersPage(orgId: string, query: { limit: number; offset: number; q: string }) {
    const all = this.members.filter((row: { orgId: string }) => row.orgId === orgId);
    void query.q;
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listMembersForExport(orgId: string, _q: string, max: number) {
    return this.members.filter((row: { orgId: string }) => row.orgId === orgId).slice(0, max);
  }
  async findMember() {
    return null;
  }
  async countActiveAdmins(orgId: string) {
    return this.members.filter(
      (member) => member.orgId === orgId && member.role === "admin" && member.disabledAt === null,
    ).length;
  }
  async setMemberDisabledAt(): Promise<never> {
    throw new Error("not used in this test");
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
  async acceptInvite(): Promise<never> {
    throw new Error("unused");
  }
  async writeAuditLog() {}
}

function user(input: {
  id: string;
  email: string;
  orgs: { orgId: string; role: OrgRole }[];
  isPlatformSuperAdmin?: boolean;
}): AuthUserRecord {
  return {
    id: input.id,
    email: input.email,
    name: input.email,
    passwordHash: "x",
    timezone: "UTC",
    deletedAt: null,
    isPlatformSuperAdmin: input.isPlatformSuperAdmin === true,
    orgs: input.orgs,
  };
}

async function build() {
  const store = new Store();
  store.orgs = [
    { id: ORG_A, name: "Acme", slug: "acme", deletedAt: null },
    { id: ORG_B, name: "Globex", slug: "globex", deletedAt: null },
  ];
  const adminA = user({
    id: USER_A,
    email: "admin-a@acme.example",
    orgs: [{ orgId: ORG_A, role: "admin" }],
  });
  const superAdmin = user({
    id: SUPER,
    email: "platform@codersmind.local",
    orgs: [],
    isPlatformSuperAdmin: true,
  });
  store.users = [adminA, superAdmin];

  const jwt = createJwtSigner("realtime-secret", "15m", "2m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerRealtimeRoutes(app, jwt, guards, "2m");

  return {
    app,
    jwt,
    tokenA: await jwt.signAccessToken({
      sub: adminA.id,
      orgId: ORG_A,
      isPlatformSuperAdmin: false,
    }),
    tokenSuper: await jwt.signAccessToken({
      sub: superAdmin.id,
      orgId: null,
      isPlatformSuperAdmin: true,
    }),
  };
}

describe("POST /api/v1/realtime/ticket", () => {
  let app: Awaited<ReturnType<typeof build>>["app"];

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it("issues a typ=sse ticket scoped to the caller's org", async () => {
    const harness = await build();
    app = harness.app;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/realtime/ticket",
      headers: { authorization: `Bearer ${harness.tokenA}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { ticket: string; orgId: string } };
    expect(body.data.orgId).toBe(ORG_A);
    const ticket = await harness.jwt.verifySseTicket(body.data.ticket);
    expect(ticket.orgId).toBe(ORG_A);
    expect(ticket.sub).toBe(USER_A);
    await expect(harness.jwt.verifyAccessToken(body.data.ticket)).rejects.toThrow();
  });

  it("rejects an access token used as if it were already an SSE ticket", async () => {
    const jwt = createJwtSigner("realtime-secret", "15m", "2m");
    await expect(jwt.verifySseTicket("not-a-jwt")).rejects.toThrow();
    const access = await jwt.signAccessToken({
      sub: USER_A,
      orgId: ORG_A,
      isPlatformSuperAdmin: false,
    });
    await expect(jwt.verifySseTicket(access)).rejects.toThrow();
  });

  it("rejects missing auth", async () => {
    const harness = await build();
    app = harness.app;
    const res = await app.inject({ method: "POST", url: "/api/v1/realtime/ticket" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe(ErrorCode.AUTH_UNAUTHORIZED);
  });

  it("rejects org mismatch via X-Org-Id", async () => {
    const harness = await build();
    app = harness.app;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/realtime/ticket",
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_B },
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects platform super-admin with no org membership", async () => {
    const harness = await build();
    app = harness.app;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/realtime/ticket",
      headers: { authorization: `Bearer ${harness.tokenSuper}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe(ErrorCode.ORG_ACCESS_DENIED);
  });
});
