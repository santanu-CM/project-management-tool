import bcrypt from "bcrypt";
import type { InviteStatus, OrgRole } from "@prisma/client";
import { parseDurationToMs, type AppConfig } from "../../config.js";
import { AppError, ErrorCode } from "../../errors.js";
import { hashToken, type Clock, type TokenGenerator } from "../../lib/crypto.js";
import type { OrgEventPublisher } from "./orgs.events.js";
import type { InviteRecord, OrgMemberRecord, OrgRecord, OrgRepository } from "./orgs.repository.js";
import { MAX_MEMBER_EXPORT_ROWS } from "./orgs.schemas.js";

const MANAGER_INVITE_ROLES: readonly OrgRole[] = ["manager", "member", "client"];

export type InvitePublic = {
  id: string;
  orgId: string;
  email: string;
  role: OrgRole;
  status: string;
  expiresAt: Date;
  createdAt: Date;
  invitedByUserId: string;
  invitedByName: string;
};

export type PageMeta = {
  limit: number;
  offset: number;
  total: number;
};

export type MemberPublic = {
  orgId: string;
  userId: string;
  role: OrgRole;
  email: string;
  name: string;
  disabledAt: string | null;
};

export class OrgService {
  constructor(
    private readonly repo: OrgRepository,
    private readonly events: OrgEventPublisher,
    private readonly clock: Clock,
    private readonly tokens: TokenGenerator,
    private readonly config: Pick<AppConfig, "inviteExpiresIn" | "bcryptCost">,
  ) {}

  async listMyOrgs(memberships: { orgId: string; role: OrgRole }[]): Promise<
    { id: string; name: string; slug: string; role: OrgRole }[]
  > {
    const orgs = await this.repo.listOrgsByIds(memberships.map((row) => row.orgId));
    const roleByOrg = new Map(memberships.map((row) => [row.orgId, row.role]));
    return orgs.map((org) => ({
      id: org.id,
      name: org.name,
      slug: org.slug,
      role: roleByOrg.get(org.id) ?? "member",
    }));
  }

  async getOrg(
    orgId: string,
    role?: OrgRole,
  ): Promise<{ id: string; name: string; slug: string; role?: OrgRole }> {
    const org = await this.requireActiveOrg(orgId);
    return { id: org.id, name: org.name, slug: org.slug, ...(role ? { role } : {}) };
  }

  async listMembers(
    orgId: string,
    query: { limit: number; offset: number; q: string },
  ): Promise<{ members: MemberPublic[]; page: PageMeta }> {
    await this.requireActiveOrg(orgId);
    const result = await this.repo.listMembersPage(orgId, query);
    return {
      members: result.rows.map(toMemberPublic),
      page: { limit: query.limit, offset: query.offset, total: result.total },
    };
  }

  async exportMembersCsv(
    orgId: string,
    q: string,
  ): Promise<{ csv: string; filename: string; rowCount: number }> {
    await this.requireActiveOrg(orgId);
    const rows = await this.repo.listMembersForExport(orgId, q, MAX_MEMBER_EXPORT_ROWS);
    if (rows.length > MAX_MEMBER_EXPORT_ROWS) {
      throw new AppError(
        ErrorCode.ORG_EXPORT_TOO_LARGE,
        `Export exceeds ${MAX_MEMBER_EXPORT_ROWS} rows; narrow the search`,
        400,
      );
    }
    const csv = buildMembersCsv(rows);
    const stamp = this.clock.now().toISOString().slice(0, 10);
    return { csv, filename: `members-${stamp}.csv`, rowCount: rows.length };
  }

  async setMemberDisabled(input: {
    actorUserId: string;
    actorRole: OrgRole;
    orgId: string;
    targetUserId: string;
    disabled: boolean;
  }) {
    await this.requireActiveOrg(input.orgId);

    const target = await this.repo.findMember(input.orgId, input.targetUserId);
    if (!target) {
      throw new AppError(ErrorCode.ORG_MEMBER_NOT_FOUND, "Organization member not found", 404);
    }

    if (input.actorRole === "manager" && target.role === "admin") {
      throw new AppError(
        ErrorCode.ORG_MEMBER_ROLE_NOT_ALLOWED,
        "Managers cannot deactivate admins",
        403,
      );
    }

    const currentlyDisabled = target.disabledAt !== null;
    if (input.disabled === currentlyDisabled) {
      return {
        orgId: target.orgId,
        userId: target.userId,
        role: target.role,
        disabledAt: target.disabledAt,
      };
    }

    if (input.disabled && target.role === "admin") {
      const activeAdmins = await this.repo.countActiveAdmins(input.orgId);
      if (activeAdmins <= 1) {
        throw new AppError(
          ErrorCode.ORG_MEMBER_LAST_ADMIN,
          "Cannot deactivate the last active admin",
          400,
        );
      }
    }

    if (input.targetUserId === input.actorUserId) {
      throw new AppError(
        ErrorCode.ORG_MEMBER_SELF_DISABLE,
        "You cannot deactivate your own membership",
        400,
      );
    }

    const now = this.clock.now();
    const updated = await this.repo.setMemberDisabledAt(
      input.orgId,
      input.targetUserId,
      input.disabled ? now : null,
    );

    await this.repo.writeAuditLog({
      orgId: input.orgId,
      actorUserId: input.actorUserId,
      action: input.disabled ? "org_member.disabled" : "org_member.reactivated",
      resourceType: "org_member",
      resourceId: input.targetUserId,
    });

    return {
      orgId: updated.orgId,
      userId: updated.userId,
      role: updated.role,
      disabledAt: updated.disabledAt,
    };
  }

  async listInvites(
    orgId: string,
    query: { limit: number; offset: number; q: string; status?: InviteStatus },
  ): Promise<{ invites: InvitePublic[]; page: PageMeta }> {
    await this.requireActiveOrg(orgId);
    const now = this.clock.now();
    const result = await this.repo.listInvitesPage(orgId, { ...query, now });
    return {
      invites: result.rows.map((row) => toInvitePublic(row, now)),
      page: { limit: query.limit, offset: query.offset, total: result.total },
    };
  }

  async createOrgWithFirstAdmin(input: {
    actorUserId: string;
    name: string;
    slug: string;
    adminEmail: string;
    adminName: string;
  }): Promise<{ organization: OrgRecord; invite: InvitePublic }> {
    const existingSlug = await this.repo.findOrgBySlug(input.slug);
    if (existingSlug) {
      throw new AppError(ErrorCode.ORG_SLUG_TAKEN, "Organization slug is already taken", 409);
    }

    const now = this.clock.now();
    const rawToken = this.tokens.randomToken();
    const expiresAt = this.inviteExpiry(now);
    const created = await this.repo.createOrgWithInvite({
      name: input.name,
      slug: input.slug,
      email: input.adminEmail,
      role: "admin",
      tokenHash: hashToken(rawToken),
      expiresAt,
      invitedByUserId: input.actorUserId,
    });

    await this.events.inviteCreated({
      inviteId: created.invite.id,
      orgId: created.org.id,
      orgName: created.org.name,
      email: input.adminEmail,
      inviteeName: input.adminName,
      role: "admin",
      inviteToken: rawToken,
      expiresAt,
      invitedByUserId: input.actorUserId,
      occurredAt: now,
    });

    return { organization: created.org, invite: toInvitePublic(created.invite, now) };
  }

  async inviteUser(input: {
    actorUserId: string;
    actorRole: OrgRole;
    orgId: string;
    email: string;
    role: OrgRole;
    bodyOrgId?: string;
  }): Promise<InvitePublic> {
    // Body orgId is ignored for writes; path/middleware orgId is the only source.
    void input.bodyOrgId;
    const org = await this.requireActiveOrg(input.orgId);
    this.assertCanInviteRole(input.actorRole, input.role);

    const existingMemberUser = await this.repo.findUserByEmail(input.email);
    if (existingMemberUser) {
      const member = await this.repo.findMember(input.orgId, existingMemberUser.id);
      if (member) {
        throw new AppError(ErrorCode.ORG_MEMBER_EXISTS, "User is already a member of this organization", 409);
      }
    }

    const now = this.clock.now();
    // An invite past its expiry can no longer be accepted, so it must not block
    // sending a fresh one (otherwise that email could never be re-invited).
    const pending = await this.repo.findPendingInvite(input.orgId, input.email);
    if (pending && pending.expiresAt.getTime() > now.getTime()) {
      throw new AppError(ErrorCode.INVITE_ALREADY_PENDING, "A pending invite already exists for this email", 409);
    }

    const rawToken = this.tokens.randomToken();
    const expiresAt = this.inviteExpiry(now);
    const invite = await this.repo.createInvite({
      orgId: input.orgId,
      email: input.email,
      role: input.role,
      tokenHash: hashToken(rawToken),
      expiresAt,
      invitedByUserId: input.actorUserId,
    });

    await this.events.inviteCreated({
      inviteId: invite.id,
      orgId: org.id,
      orgName: org.name,
      email: input.email,
      role: input.role,
      inviteToken: rawToken,
      expiresAt,
      invitedByUserId: input.actorUserId,
      occurredAt: now,
    });

    return toInvitePublic(invite, now);
  }

  async acceptInvite(input: {
    token: string;
    name: string;
    password: string;
    timezone?: string;
    bodyOrgId?: string;
  }): Promise<{ userId: string; orgId: string; role: OrgRole }> {
    // Invite.orgId is authoritative. A body orgId must never rebind the membership.
    void input.bodyOrgId;

    const stored = await this.repo.findInviteByTokenHash(hashToken(input.token));
    if (!stored) {
      throw new AppError(ErrorCode.INVITE_TOKEN_INVALID, "Invite token is not valid", 400);
    }
    if (stored.status === "accepted") {
      throw new AppError(ErrorCode.INVITE_ALREADY_ACCEPTED, "Invite has already been accepted", 409);
    }
    if (stored.status === "revoked") {
      throw new AppError(ErrorCode.INVITE_REVOKED, "Invite has been revoked", 400);
    }
    if (stored.status === "expired" || stored.expiresAt.getTime() <= this.clock.now().getTime()) {
      throw new AppError(ErrorCode.INVITE_EXPIRED, "Invite has expired", 400);
    }

    await this.requireActiveOrg(stored.orgId);

    const existing = await this.repo.findUserByEmail(stored.email);
    if (existing) {
      const member = await this.repo.findMember(stored.orgId, existing.id);
      if (member) {
        throw new AppError(ErrorCode.ORG_MEMBER_EXISTS, "User is already a member of this organization", 409);
      }
      if (existing.passwordHash) {
        const passwordOk = await bcrypt.compare(input.password, existing.passwordHash);
        if (!passwordOk) {
          throw new AppError(ErrorCode.AUTH_INVALID_CREDENTIALS, "Email or password is incorrect", 401);
        }
      }
    }

    const shouldSetPassword = !existing?.passwordHash;
    const passwordHash = shouldSetPassword
      ? await bcrypt.hash(input.password, this.config.bcryptCost)
      : null;

    const accepted = await this.repo.acceptInvite({
      inviteId: stored.id,
      orgId: stored.orgId,
      role: stored.role,
      email: stored.email,
      name: existing ? existing.name : input.name,
      timezone: input.timezone,
      passwordHash,
      existingUserId: existing?.id ?? null,
      acceptedAt: this.clock.now(),
    });

    return { userId: accepted.userId, orgId: stored.orgId, role: stored.role };
  }

  private async requireActiveOrg(orgId: string): Promise<OrgRecord> {
    const org = await this.repo.findOrgById(orgId);
    if (!org || org.deletedAt) {
      throw new AppError(ErrorCode.ORG_NOT_FOUND, "Organization not found", 404);
    }
    return org;
  }

  private assertCanInviteRole(actorRole: OrgRole, invitedRole: OrgRole): void {
    if (actorRole === "admin") {
      return;
    }
    if (actorRole === "manager" && MANAGER_INVITE_ROLES.includes(invitedRole)) {
      return;
    }
    throw new AppError(
      ErrorCode.INVITE_ROLE_NOT_ALLOWED,
      "This role cannot be assigned by the current user",
      403,
    );
  }

  private inviteExpiry(now: Date): Date {
    return new Date(now.getTime() + parseDurationToMs(this.config.inviteExpiresIn));
  }
}

function effectiveInviteStatus(invite: InviteRecord, now: Date): string {
  if (invite.status === "pending" && invite.expiresAt.getTime() <= now.getTime()) {
    return "expired";
  }
  return invite.status;
}

function toInvitePublic(invite: InviteRecord, now: Date): InvitePublic {
  return {
    id: invite.id,
    orgId: invite.orgId,
    email: invite.email,
    role: invite.role,
    status: effectiveInviteStatus(invite, now),
    expiresAt: invite.expiresAt,
    createdAt: invite.createdAt,
    invitedByUserId: invite.invitedByUserId,
    invitedByName: invite.invitedByName,
  };
}

function toMemberPublic(row: OrgMemberRecord): MemberPublic {
  return {
    orgId: row.orgId,
    userId: row.userId,
    role: row.role,
    email: row.email,
    name: row.name,
    disabledAt: row.disabledAt ? row.disabledAt.toISOString() : null,
  };
}

/** CSV cell escaping + formula-injection guard (matches Team page export). */
function csvCell(value: string): string {
  let text = value.replace(/\r\n|\n|\r/g, " ");
  if (/^[=+\-@]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function buildMembersCsv(rows: OrgMemberRecord[]): string {
  const header = ["Name", "Email", "Role", "Status"].map(csvCell).join(",");
  const body = rows.map((row) =>
    [
      row.name,
      row.email,
      row.role,
      row.disabledAt ? "Deactivated" : "Active",
    ]
      .map(csvCell)
      .join(","),
  );
  return `\uFEFF${[header, ...body].join("\n")}`;
}
