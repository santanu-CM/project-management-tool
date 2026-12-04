import bcrypt from "bcrypt";
import { parseDurationToMs, type AppConfig } from "../../config.js";
import { AppError, ErrorCode, invalidCredentials } from "../../errors.js";
import { hashToken, type Clock, type TokenGenerator } from "../../lib/crypto.js";
import type { AuthEventPublisher } from "./auth.events.js";
import type { JwtSigner } from "./auth.jwt.js";
import type { AuthRepository, AuthUserRecord } from "./auth.repository.js";

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
};

export type LoginResult = AuthTokens & {
  user: {
    id: string;
    email: string;
    name: string;
    timezone: string;
  };
  orgs: { orgId: string; role: string }[];
  isPlatformSuperAdmin: boolean;
};

export class AuthService {
  constructor(
    private readonly repo: AuthRepository,
    private readonly jwt: JwtSigner,
    private readonly events: AuthEventPublisher,
    private readonly clock: Clock,
    private readonly tokens: TokenGenerator,
    private readonly config: Pick<
      AppConfig,
      "refreshTokenExpiresIn" | "passwordResetExpiresIn" | "bcryptCost"
    >,
  ) {}

  async login(input: { email: string; password: string }): Promise<LoginResult> {
    const user = await this.repo.findUserByEmail(input.email);
    if (!this.canAuthenticate(user)) {
      throw invalidCredentials();
    }

    const passwordOk = await bcrypt.compare(input.password, user.passwordHash ?? "");
    if (!passwordOk) {
      throw invalidCredentials();
    }

    const tokens = await this.issueSession(user);
    return {
      ...tokens,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        timezone: user.timezone,
      },
      orgs: user.orgs,
      isPlatformSuperAdmin: user.isPlatformSuperAdmin,
    };
  }

  async refresh(input: { refreshToken: string }): Promise<AuthTokens> {
    const tokenHash = hashToken(input.refreshToken);
    const stored = await this.repo.findRefreshTokenByHash(tokenHash);
    const now = this.clock.now();

    if (!stored) {
      throw new AppError(ErrorCode.AUTH_REFRESH_REVOKED, "Refresh token is not valid", 401);
    }
    if (stored.revokedAt) {
      throw new AppError(ErrorCode.AUTH_REFRESH_REVOKED, "Refresh token has been revoked", 401);
    }
    if (stored.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(ErrorCode.AUTH_REFRESH_EXPIRED, "Refresh token has expired", 401);
    }

    const user = await this.repo.findUserById(stored.userId);
    if (!this.canAuthenticate(user)) {
      throw invalidCredentials();
    }

    const rawRefresh = this.tokens.randomToken();
    await this.repo.rotateRefreshToken({
      oldId: stored.id,
      userId: user.id,
      tokenHash: hashToken(rawRefresh),
      expiresAt: new Date(now.getTime() + parseDurationToMs(this.config.refreshTokenExpiresIn)),
      revokedAt: now,
    });

    const accessToken = await this.signAccess(user);
    return { accessToken, refreshToken: rawRefresh };
  }

  async logout(input: { refreshToken: string }): Promise<void> {
    const stored = await this.repo.findRefreshTokenByHash(hashToken(input.refreshToken));
    if (!stored || stored.revokedAt) {
      return;
    }
    await this.repo.revokeRefreshToken(stored.id, this.clock.now());
  }

  async requestPasswordReset(input: { email: string }): Promise<void> {
    const user = await this.repo.findUserByEmail(input.email);
    if (!this.canAuthenticate(user)) {
      return;
    }

    const rawToken = this.tokens.randomToken();
    const now = this.clock.now();
    const expiresAt = new Date(
      now.getTime() + parseDurationToMs(this.config.passwordResetExpiresIn),
    );
    await this.repo.createPasswordResetToken({
      userId: user.id,
      tokenHash: hashToken(rawToken),
      expiresAt,
    });
    await this.events.passwordResetRequested({
      userId: user.id,
      email: user.email,
      resetToken: rawToken,
      expiresAt,
      occurredAt: now,
    });
  }

  async confirmPasswordReset(input: { token: string; password: string }): Promise<void> {
    const stored = await this.repo.findPasswordResetByHash(hashToken(input.token));
    if (!stored) {
      throw new AppError(
        ErrorCode.AUTH_RESET_TOKEN_INVALID,
        "Password reset token is not valid",
        400,
      );
    }
    if (stored.usedAt) {
      throw new AppError(
        ErrorCode.AUTH_RESET_TOKEN_USED,
        "Password reset token has already been used",
        409,
      );
    }
    if (stored.expiresAt.getTime() <= this.clock.now().getTime()) {
      throw new AppError(
        ErrorCode.AUTH_RESET_TOKEN_INVALID,
        "Password reset token is not valid",
        400,
      );
    }

    const passwordHash = await bcrypt.hash(input.password, this.config.bcryptCost);
    await this.repo.completePasswordReset({
      resetId: stored.id,
      userId: stored.userId,
      passwordHash,
      usedAt: this.clock.now(),
    });
  }

  private canAuthenticate(user: AuthUserRecord | null): user is AuthUserRecord {
    return user !== null && user.deletedAt === null && Boolean(user.passwordHash);
  }

  private async issueSession(user: AuthUserRecord): Promise<AuthTokens> {
    const rawRefresh = this.tokens.randomToken();
    await this.repo.createRefreshToken({
      userId: user.id,
      tokenHash: hashToken(rawRefresh),
      expiresAt: new Date(
        this.clock.now().getTime() + parseDurationToMs(this.config.refreshTokenExpiresIn),
      ),
    });
    const accessToken = await this.signAccess(user);
    return { accessToken, refreshToken: rawRefresh };
  }

  private signAccess(user: AuthUserRecord): Promise<string> {
    const orgId = user.orgs.length === 1 ? user.orgs[0].orgId : null;
    return this.jwt.signAccessToken({
      sub: user.id,
      orgId,
      isPlatformSuperAdmin: user.isPlatformSuperAdmin,
    });
  }
}
