import { describe, expect, it } from "vitest";
import type { InviteStatus, OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import { noopOrgEventPublisher } from "./orgs.events.js";
import type {
  InvitePageQuery,
  InviteRecord,
  OrgMemberRecord,
  OrgRecord,
  OrgRepository,
  PageQuery,
  PageResult,
} from "./orgs.repository.js";
import { MAX_MEMBER_EXPORT_ROWS } from "./orgs.schemas.js";
import { OrgService } from "./orgs.service.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const NOW = new Date("2026-09-24T12:00:00.000Z");

function member(i: number, overrides: Partial<OrgMemberRecord> = {}): OrgMemberRecord {
  return {
    orgId: ORG,
    userId: `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`,
    role: "member",
    email: `user${i}@acme.example`,
    name: `User ${i}`,
    disabledAt: null,
    ...overrides,
  };
}

class FakeRepo implements OrgRepository {
  members: OrgMemberRecord[] = [];
  invites: InviteRecord[] = [];
  orgs: OrgRecord[] = [{ id: ORG, name: "Acme", slug: "acme", deletedAt: null }];

  async findOrgById(id: string) {
    return this.orgs.find((o) => o.id === id) ?? null;
  }
  async findOrgBySlug() {
    return null;
  }
  async listOrgsByIds(ids: string[]) {
    return this.orgs.filter((o) => ids.includes(o.id));
  }
  async listMembersPage(orgId: string, query: PageQuery): Promise<PageResult<OrgMemberRecord>> {
    const needle = query.q.trim().toLowerCase();
    let all = this.members.filter((row) => row.orgId === orgId);
    if (needle) {
      all = all.filter(
        (row) =>
          row.name.toLowerCase().includes(needle) || row.email.toLowerCase().includes(needle),
      );
    }
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listMembersForExport(orgId: string, q: string, max: number) {
    const needle = q.trim().toLowerCase();
    let all = this.members.filter((row) => row.orgId === orgId);
    if (needle) {
      all = all.filter(
        (row) =>
          row.name.toLowerCase().includes(needle) || row.email.toLowerCase().includes(needle),
      );
    }
    return all.slice(0, max + 1);
  }
  async findMember() {
    return null;
  }
  async countActiveAdmins() {
    return 1;
  }
  async setMemberDisabledAt(): Promise<never> {
    throw new Error("unused");
  }
  async findUserByEmail() {
    return null;
  }
  async findPendingInvite() {
    return null;
  }
  async findInviteByTokenHash() {
    return null;
  }
  async listInvitesPage(orgId: string, query: InvitePageQuery): Promise<PageResult<InviteRecord>> {
    const needle = query.q.trim().toLowerCase();
    let all = this.invites.filter((invite) => invite.orgId === orgId);
    if (needle) {
      all = all.filter((invite) => invite.email.toLowerCase().includes(needle));
    }
    if (query.status) {
      all = all.filter((invite) => invite.status === query.status);
    }
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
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
}

function serviceOf(repo: FakeRepo) {
  return new OrgService(
    repo,
    noopOrgEventPublisher,
    { now: () => NOW },
    { randomToken: () => "tok" },
    { inviteExpiresIn: "72h", bcryptCost: 4 },
  );
}

describe("OrgService members/invites pagination", () => {
  it("defaults to page size 50 with correct total and slice", async () => {
    const repo = new FakeRepo();
    repo.members = Array.from({ length: 75 }, (_, i) => member(i));
    const service = serviceOf(repo);
    const page0 = await service.listMembers(ORG, { limit: 50, offset: 0, q: "" });
    expect(page0.page).toEqual({ limit: 50, offset: 0, total: 75 });
    expect(page0.members).toHaveLength(50);
    expect(page0.members[0].email).toBe("user0@acme.example");
    expect(page0.members[49].email).toBe("user49@acme.example");

    const page1 = await service.listMembers(ORG, { limit: 50, offset: 50, q: "" });
    expect(page1.page.total).toBe(75);
    expect(page1.members).toHaveLength(25);
    expect(page1.members[0].email).toBe("user50@acme.example");
  });

  it("out-of-range offset returns empty members with correct total", async () => {
    const repo = new FakeRepo();
    repo.members = [member(0), member(1)];
    const service = serviceOf(repo);
    const page = await service.listMembers(ORG, { limit: 50, offset: 100, q: "" });
    expect(page.members).toEqual([]);
    expect(page.page).toEqual({ limit: 50, offset: 100, total: 2 });
  });

  it("q filters across the whole org, not the current page", async () => {
    const repo = new FakeRepo();
    repo.members = Array.from({ length: 60 }, (_, i) => member(i));
    repo.members[55] = member(55, { name: "Zebra Unique", email: "zebra@acme.example" });
    const service = serviceOf(repo);
    const page = await service.listMembers(ORG, { limit: 50, offset: 0, q: "zebra" });
    expect(page.page.total).toBe(1);
    expect(page.members).toHaveLength(1);
    expect(page.members[0].email).toBe("zebra@acme.example");
  });

  it("export returns all matching rows for q, not a page", async () => {
    const repo = new FakeRepo();
    repo.members = [
      member(0, { name: "Alpha", email: "a@acme.example" }),
      member(1, { name: "Beta Match", email: "b@acme.example" }),
      member(2, { name: "Gamma Match", email: "c@acme.example" }),
      member(3, { name: "Delta", email: "d@acme.example" }),
    ];
    const service = serviceOf(repo);
    const listed = await service.listMembers(ORG, { limit: 1, offset: 0, q: "match" });
    expect(listed.members).toHaveLength(1);
    expect(listed.page.total).toBe(2);

    const exported = await service.exportMembersCsv(ORG, "match");
    expect(exported.rowCount).toBe(2);
    expect(exported.csv).toContain("b@acme.example");
    expect(exported.csv).toContain("c@acme.example");
    expect(exported.csv).not.toContain("a@acme.example");
  });

  it("export rejects when over safety cap", async () => {
    const repo = new FakeRepo();
    repo.members = Array.from({ length: MAX_MEMBER_EXPORT_ROWS + 1 }, (_, i) => member(i));
    const service = serviceOf(repo);
    await expect(service.exportMembersCsv(ORG, "")).rejects.toMatchObject({
      code: ErrorCode.ORG_EXPORT_TOO_LARGE,
    });
  });

  it("invite status and email q are applied server-side", async () => {
    const repo = new FakeRepo();
    const base = {
      orgId: ORG,
      role: "member" as OrgRole,
      tokenHash: "h",
      invitedByUserId: "u",
      invitedByName: "Admin",
      createdAt: NOW,
      expiresAt: new Date("2026-09-30T00:00:00.000Z"),
    };
    repo.invites = [
      { id: "1", email: "pending@acme.example", status: "pending" as InviteStatus, ...base },
      { id: "2", email: "done@acme.example", status: "accepted" as InviteStatus, ...base },
      { id: "3", email: "other-pending@x.example", status: "pending" as InviteStatus, ...base },
    ];
    const service = serviceOf(repo);
    const page = await service.listInvites(ORG, {
      limit: 50,
      offset: 0,
      q: "acme",
      status: "pending",
    });
    expect(page.page.total).toBe(1);
    expect(page.invites[0].email).toBe("pending@acme.example");
  });
});
