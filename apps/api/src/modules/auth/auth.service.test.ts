import { describe, expect, it } from "vitest";
import bcrypt from "bcrypt";
import { AppError, ErrorCode } from "../../errors.js";
import { hashToken, type Clock, type TokenGenerator } from "../../lib/crypto.js";
import {
  noopAuthEventPublisher,
  type AuthEventPublisher,
  type PasswordResetRequestedInput,
} from "./auth.events.js";
import { createJwtSigner } from "./auth.jwt.js";
import type {
  AuthRepository,
  AuthUserRecord,
  PasswordResetRecord,
  RefreshTokenRecord,
} from "./auth.repository.js";
import { AuthService } from "./auth.service.js";

const NOW = new Date("2026-09-10T12:00:00.000Z");
const PASSWORD = "unit-test-only-password";

function createClock(now: Date): Clock {
  return { now: () => new Date(now.getTime()) };
}

function createTokens(sequence: string[]): TokenGenerator {
  const values = [...sequence];
  return {
    randomToken: () => {
      const next = values.shift();
      if (!next) {
        throw new Error("token sequence exhausted");
      }
      return next;
    },
  };
}

class FakeAuthRepository implements AuthRepository {
  users: AuthUserRecord[] = [];
  refresh: RefreshTokenRecord[] = [];
  resets: PasswordResetRecord[] = [];
  private refreshId = 0;
  private resetId = 0;

  async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
    return (
      this.users.find((user) => user.email.toLowerCase() === email.toLowerCase()) ?? null
    );
  }

  async findUserById(id: string): Promise<AuthUserRecord | null> {
    return this.users.find((user) => user.id === id) ?? null;
  }

  async createRefreshToken(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void> {
    this.refreshId += 1;
    this.refresh.push({
      id: `refresh-${this.refreshId}`,
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
    });
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return this.refresh.find((row) => row.tokenHash === tokenHash) ?? null;
  }

  async rotateRefreshToken(input: {
    oldId: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    revokedAt: Date;
  }): Promise<void> {
    const existing = this.refresh.find((row) => row.id === input.oldId);
    if (existing) {
      existing.revokedAt = input.revokedAt;
    }
    await this.createRefreshToken({
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
    });
  }

  async revokeRefreshToken(id: string, revokedAt: Date): Promise<void> {
    const existing = this.refresh.find((row) => row.id === id);
    if (existing) {
      existing.revokedAt = revokedAt;
    }
  }

  async createPasswordResetToken(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void> {
    this.resetId += 1;
    this.resets.push({
      id: `reset-${this.resetId}`,
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      usedAt: null,
    });
  }

  async findPasswordResetByHash(tokenHash: string): Promise<PasswordResetRecord | null> {
    return this.resets.find((row) => row.tokenHash === tokenHash) ?? null;
  }

  async completePasswordReset(input: {
    resetId: string;
    userId: string;
    passwordHash: string;
    usedAt: Date;
  }): Promise<void> {
    const user = this.users.find((row) => row.id === input.userId);
    if (user) {
      user.passwordHash = input.passwordHash;
    }
    const reset = this.resets.find((row) => row.id === input.resetId);
    if (reset) {
      reset.usedAt = input.usedAt;
    }
    for (const row of this.refresh) {
      if (row.userId === input.userId && row.revokedAt === null) {
        row.revokedAt = input.usedAt;
      }
    }
  }
}

function createRecordingPublisher(): {
  publisher: AuthEventPublisher;
  events: PasswordResetRequestedInput[];
} {
  const events: PasswordResetRequestedInput[] = [];
  return {
    events,
    publisher: {
      async passwordResetRequested(input) {
        events.push(input);
      },
    },
  };
}

async function setup(options?: {
  deleted?: boolean;
  tokens?: string[];
  events?: AuthEventPublisher;
}) {
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  const repo = new FakeAuthRepository();
  const user: AuthUserRecord = {
    id: "user-1",
    email: "admin-a@acme.example",
    name: "Acme Admin",
    timezone: "America/New_York",
    passwordHash,
    deletedAt: options?.deleted ? NOW : null,
    isPlatformSuperAdmin: false,
    orgs: [{ orgId: "org-a", role: "admin" }],
  };
  repo.users.push(user);

  const service = new AuthService(
    repo,
    createJwtSigner("test-secret", "15m"),
    options?.events ?? noopAuthEventPublisher,
    createClock(NOW),
    createTokens(options?.tokens ?? ["refresh-1", "refresh-2", "reset-1"]),
    {
      refreshTokenExpiresIn: "7d",
      passwordResetExpiresIn: "1h",
      bcryptCost: 4,
    },
  );

  return { repo, service, user };
}

describe("AuthService", () => {
  it("logs in with valid email and password", async () => {
    const { service, user } = await setup({ tokens: ["refresh-login"] });
    const result = await service.login({ email: user.email, password: PASSWORD });

    expect(result.accessToken).toEqual(expect.any(String));
    expect(result.refreshToken).toBe("refresh-login");
    expect(result.user.email).toBe(user.email);
    expect(result.orgs).toEqual([{ orgId: "org-a", role: "admin" }]);
    expect(result.isPlatformSuperAdmin).toBe(false);
  });

  it("rejects a wrong password", async () => {
    const { service, user } = await setup();
    await expect(
      service.login({ email: user.email, password: "WrongPassword1" }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_INVALID_CREDENTIALS,
      statusCode: 401,
    } satisfies Partial<AppError>);
  });

  it("rejects login for a deleted user the same as bad credentials", async () => {
    const { service, user } = await setup({ deleted: true });
    await expect(
      service.login({ email: user.email, password: PASSWORD }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
  });

  it("rejects an expired refresh token", async () => {
    const { repo, service, user } = await setup();
    repo.refresh.push({
      id: "refresh-old",
      userId: user.id,
      tokenHash: hashToken("expired-refresh"),
      expiresAt: new Date("2026-09-01T00:00:00.000Z"),
      revokedAt: null,
    });

    await expect(service.refresh({ refreshToken: "expired-refresh" })).rejects.toMatchObject({
      code: ErrorCode.AUTH_REFRESH_EXPIRED,
      statusCode: 401,
    });
  });

  it("publishes password_reset_requested with the raw token after persist", async () => {
    const recorded = createRecordingPublisher();
    const { service, user } = await setup({
      tokens: ["reset-raw"],
      events: recorded.publisher,
    });

    await service.requestPasswordReset({ email: user.email });

    expect(recorded.events).toEqual([
      {
        userId: user.id,
        email: user.email,
        resetToken: "reset-raw",
        expiresAt: new Date("2026-09-10T13:00:00.000Z"),
        occurredAt: NOW,
      },
    ]);
  });

  it("resets the password with a valid unused token", async () => {
    const { repo, service, user } = await setup({
      tokens: ["reset-raw", "refresh-after-reset"],
    });
    await service.requestPasswordReset({ email: user.email });

    await service.confirmPasswordReset({
      token: "reset-raw",
      password: "NewPassword123!",
    });

    const reset = repo.resets[0];
    expect(reset.usedAt).toEqual(NOW);
    expect(user.passwordHash).toBeTruthy();
    const matches = await bcrypt.compare("NewPassword123!", user.passwordHash ?? "");
    expect(matches).toBe(true);

    const login = await service.login({
      email: user.email,
      password: "NewPassword123!",
    });
    expect(login.user.id).toBe(user.id);
  });

  it("rejects a password reset token that was already used", async () => {
    const { service, user } = await setup({ tokens: ["reset-raw"] });
    await service.requestPasswordReset({ email: user.email });
    await service.confirmPasswordReset({
      token: "reset-raw",
      password: "NewPassword123!",
    });

    await expect(
      service.confirmPasswordReset({
        token: "reset-raw",
        password: "AnotherPassword123!",
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_RESET_TOKEN_USED,
      statusCode: 409,
    });
  });
});
