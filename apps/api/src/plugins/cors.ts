import cors from "@fastify/cors";
import type { FastifyInstance } from "fastify";

/**
 * Parses CORS_ALLOWED_ORIGINS: a comma-separated list of exact origins such as
 * `https://pm.example.com`. Wildcards are rejected - the API is only ever
 * meant to be called by our own frontend.
 */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  const origins: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const value = part.trim();
    if (!value) {
      continue;
    }
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`CORS_ALLOWED_ORIGINS: "${value}" is not a valid origin`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(`CORS_ALLOWED_ORIGINS: "${value}" must be http or https`);
    }
    if (url.origin !== value) {
      throw new Error(
        `CORS_ALLOWED_ORIGINS: "${value}" must be an origin only (scheme, host, optional port) - expected "${url.origin}"`,
      );
    }
    if (!origins.includes(url.origin)) {
      origins.push(url.origin);
    }
  }
  return origins;
}

/**
 * Cross-origin access is off unless origins are configured.
 *
 * The frontend normally shares an origin with the API (Vite proxy locally,
 * Nginx in production), which needs no CORS at all. With an empty list this
 * registers nothing: no Access-Control-* headers are sent, so browsers refuse
 * every cross-origin read. With a list, only those exact origins are allowed.
 *
 * Credentials stay disabled: the API authenticates with a bearer token in the
 * Authorization header, never with cookies.
 */
export async function registerCors(app: FastifyInstance, allowedOrigins: string[]): Promise<void> {
  if (allowedOrigins.length === 0) {
    return;
  }
  await app.register(cors, {
    origin: allowedOrigins,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Authorization", "Content-Type", "X-Org-Id", "X-Support-Access"],
    credentials: false,
    maxAge: 600,
  });
}
