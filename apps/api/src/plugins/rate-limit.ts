import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import { createRedisRateLimitStore } from "./rate-limit-store.js";

type RateLimitRedis = Parameters<typeof createRedisRateLimitStore>[0];

/**
 * Registers per-route rate limiting (routes opt in with `config.rateLimit`).
 *
 * With `redis`, counters are shared by every API instance. Without it (unit
 * tests) they are in-memory and per-process.
 *
 * `skipOnError`: if Redis cannot be reached the request is allowed and the
 * failure is logged (`rate_limit_store_failed`). A Redis outage must not take
 * login and every write endpoint down with it.
 */
export async function registerRateLimit(
  app: FastifyInstance,
  options: { redis?: RateLimitRedis } = {},
): Promise<void> {
  const base = { global: false, max: 10, timeWindow: "1 minute" } as const;
  if (!options.redis) {
    await app.register(rateLimit, base);
    return;
  }
  const store = createRedisRateLimitStore(options.redis, {
    warn: (details, message) => app.log.warn(details, message),
  });
  await app.register(rateLimit, { ...base, store, skipOnError: true });
}
