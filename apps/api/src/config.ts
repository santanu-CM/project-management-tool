import { parseAllowedOrigins } from "./plugins/cors.js";

const DURATION_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

export function parseDurationToMs(input: string): number {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(input);
  if (!match) {
    throw new Error(`Invalid duration: ${input}`);
  }
  const amount = Number(match[1]);
  const unit = match[2];
  return amount * DURATION_MS[unit];
}

/** Values shipped in .env.example / code defaults - never valid in production. */
const PLACEHOLDER_JWT_SECRETS = new Set(["dev-only-change-me", "replace-me-before-running-api"]);
const MIN_PRODUCTION_JWT_SECRET_LENGTH = 32;

export type AppConfig = {
  nodeEnv: string;
  /** True only when the API sits behind our own reverse proxy (Nginx). */
  trustProxy: boolean;
  /** Approximate cap for the pm.events Redis stream (XADD MAXLEN ~). */
  eventStreamMaxLen: number;
  /** Exact origins allowed to call the API cross-origin. Empty = none. */
  corsAllowedOrigins: string[];
  apiPort: number;
  databaseUrl: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  refreshTokenExpiresIn: string;
  passwordResetExpiresIn: string;
  inviteExpiresIn: string;
  sseTicketExpiresIn: string;
  bcryptCost: number;
  redisUrl: string;
  r2Endpoint: string;
  r2AccessKeyId: string;
  r2SecretAccessKey: string;
  r2Bucket: string;
  r2Region: string;
  r2ForcePathStyle: boolean;
  r2PresignPutExpiresIn: string;
  r2PresignGetExpiresIn: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  const jwtSecret = env.JWT_SECRET ?? "dev-only-change-me";
  if (nodeEnv === "production") {
    if (!env.JWT_SECRET || PLACEHOLDER_JWT_SECRETS.has(jwtSecret)) {
      throw new Error("JWT_SECRET is required in production");
    }
    if (jwtSecret.length < MIN_PRODUCTION_JWT_SECRET_LENGTH) {
      throw new Error(
        `JWT_SECRET must be at least ${MIN_PRODUCTION_JWT_SECRET_LENGTH} characters in production`,
      );
    }
  }

  const eventStreamMaxLen = Number(env.EVENT_STREAM_MAXLEN ?? 100_000);
  if (!Number.isInteger(eventStreamMaxLen) || eventStreamMaxLen < 1000) {
    throw new Error("EVENT_STREAM_MAXLEN must be an integer of at least 1000");
  }

  return {
    nodeEnv,
    trustProxy: env.TRUST_PROXY === "true",
    eventStreamMaxLen,
    corsAllowedOrigins: parseAllowedOrigins(env.CORS_ALLOWED_ORIGINS),
    apiPort: Number(env.API_PORT ?? 3000),
    databaseUrl: env.DATABASE_URL ?? "",
    jwtSecret,
    jwtExpiresIn: env.JWT_EXPIRES_IN ?? "15m",
    refreshTokenExpiresIn: env.REFRESH_TOKEN_EXPIRES_IN ?? "7d",
    passwordResetExpiresIn: env.PASSWORD_RESET_EXPIRES_IN ?? "1h",
    inviteExpiresIn: env.INVITE_EXPIRES_IN ?? "72h",
    sseTicketExpiresIn: env.SSE_TICKET_EXPIRES_IN ?? "2m",
    bcryptCost: Number(env.BCRYPT_COST ?? 10),
    redisUrl: env.REDIS_URL ?? "redis://localhost:6380",
    r2Endpoint: env.R2_ENDPOINT ?? "http://localhost:9000",
    r2AccessKeyId: env.R2_ACCESS_KEY_ID ?? "pmtool",
    r2SecretAccessKey: env.R2_SECRET_ACCESS_KEY ?? "",
    r2Bucket: env.R2_BUCKET ?? "pm-tool-dev",
    r2Region: env.R2_REGION ?? "us-east-1",
    r2ForcePathStyle: env.R2_FORCE_PATH_STYLE !== "false",
    r2PresignPutExpiresIn: env.R2_PRESIGN_PUT_EXPIRES_IN ?? "15m",
    r2PresignGetExpiresIn: env.R2_PRESIGN_GET_EXPIRES_IN ?? "5m",
  };
}
