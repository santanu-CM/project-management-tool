import type { OrgRole, PrismaClient } from "@prisma/client";

export type AuthOrgMembership = {
  orgId: string;
  role: OrgRole;
};

export type AuthUserRecord = {
  id: string;
  email: string;
  name: string;
  timezone: string;
  passwordHash: string | null;
  deletedAt: Date | null;
  isPlatformSuperAdmin: boolean;
  orgs: AuthOrgMembership[];
};

export type RefreshTokenRecord = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
};

export type PasswordResetRecord = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
};

export type AuthRepository = {
  findUserByEmail: (email: string) => Promise<AuthUserRecord | null>;
  findUserById: (id: string) => Promise<AuthUserRecord | null>;
  createRefreshToken: (input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }) => Promise<void>;
  findRefreshTokenByHash: (tokenHash: string) => Promise<RefreshTokenRecord | null>;
  rotateRefreshToken: (input: {
    oldId: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    revokedAt: Date;
  }) => Promise<void>;
  revokeRefreshToken: (id: string, revokedAt: Date) => Promise<void>;
  createPasswordResetToken: (input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }) => Promise<void>;
  findPasswordResetByHash: (tokenHash: string) => Promise<PasswordResetRecord | null>;
  completePasswordReset: (input: {
    resetId: string;
    userId: string;
    passwordHash: string;
    usedAt: Date;
  }) => Promise<void>;
};

function toAuthUser(user: {
  id: string;
  email: string;
  name: string;
  timezone: string;
  passwordHash: string | null;
  deletedAt: Date | null;
  platformSuperAdmin: { userId: string } | null;
  orgMembers: { orgId: string; role: OrgRole }[];
}): AuthUserRecord {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    timezone: user.timezone,
    passwordHash: user.passwordHash,
    deletedAt: user.deletedAt,
    isPlatformSuperAdmin: user.platformSuperAdmin !== null,
    orgs: user.orgMembers.map((member) => ({ orgId: member.orgId, role: member.role })),
  };
}

/** Active memberships only - disabled org_members are excluded from auth. */
const userInclude = {
  platformSuperAdmin: true,
  orgMembers: {
    where: { disabledAt: null },
    select: { orgId: true, role: true },
  },
} as const;

export function createPrismaAuthRepository(prisma: PrismaClient): AuthRepository {
  return {
    async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
      const user = await prisma.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        include: userInclude,
      });
      return user ? toAuthUser(user) : null;
    },

    async findUserById(id: string): Promise<AuthUserRecord | null> {
      const user = await prisma.user.findUnique({
        where: { id },
        include: userInclude,
      });
      return user ? toAuthUser(user) : null;
    },

    async createRefreshToken(input): Promise<void> {
      await prisma.refreshToken.create({
        data: {
          userId: input.userId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
        },
      });
    },

    async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
      return prisma.refreshToken.findFirst({
        where: { tokenHash },
      });
    },

    async rotateRefreshToken(input): Promise<void> {
      await prisma.$transaction([
        prisma.refreshToken.update({
          where: { id: input.oldId },
          data: { revokedAt: input.revokedAt },
        }),
        prisma.refreshToken.create({
          data: {
            userId: input.userId,
            tokenHash: input.tokenHash,
            expiresAt: input.expiresAt,
          },
        }),
      ]);
    },

    async revokeRefreshToken(id: string, revokedAt: Date): Promise<void> {
      await prisma.refreshToken.update({
        where: { id },
        data: { revokedAt },
      });
    },

    async createPasswordResetToken(input): Promise<void> {
      await prisma.passwordResetToken.create({
        data: {
          userId: input.userId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
        },
      });
    },

    async findPasswordResetByHash(tokenHash: string): Promise<PasswordResetRecord | null> {
      return prisma.passwordResetToken.findFirst({
        where: { tokenHash },
      });
    },

    async completePasswordReset(input): Promise<void> {
      await prisma.$transaction([
        prisma.user.update({
          where: { id: input.userId },
          data: { passwordHash: input.passwordHash },
        }),
        prisma.passwordResetToken.update({
          where: { id: input.resetId },
          data: { usedAt: input.usedAt },
        }),
        prisma.refreshToken.updateMany({
          where: { userId: input.userId, revokedAt: null },
          data: { revokedAt: input.usedAt },
        }),
      ]);
    },
  };
}
