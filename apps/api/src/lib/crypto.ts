import { createHash, randomBytes } from "node:crypto";

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

export type Clock = {
  now: () => Date;
};

export const systemClock: Clock = {
  now: () => new Date(),
};

export type TokenGenerator = {
  randomToken: () => string;
};

export const systemTokenGenerator: TokenGenerator = {
  randomToken,
};
