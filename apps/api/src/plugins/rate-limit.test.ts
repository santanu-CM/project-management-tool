import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerErrorHandler } from "./error-handler.js";
import { parseRateLimitReply, RATE_LIMIT_KEY_PREFIX } from "./rate-limit-store.js";
import { registerRateLimit } from "./rate-limit.js";

/**
 * Stands in for Redis: runs the same INCR / first-hit-expiry logic the Lua
 * script performs, against a shared map, so two apps can share counters.
 */
class FakeRedis {
  counters = new Map<string, { count: number; expiresAt: number }>();
  calls: { key: string; windowMs: number }[] = [];
  failing = false;
  now = 1_000_000;

  eval = async (_script: string, options: { keys: string[]; arguments: string[] }) => {
    if (this.failing) {
      throw new Error("redis unavailable");
    }
    const key = options.keys[0];
    const windowMs = Number(options.arguments[0]);
    this.calls.push({ key, windowMs });
    const existing = this.counters.get(key);
    if (!existing || existing.expiresAt <= this.now) {
      this.counters.set(key, { count: 1, expiresAt: this.now + windowMs });
      return [1, windowMs];
    }
    existing.count += 1;
    return [existing.count, existing.expiresAt - this.now];
  };
}

async function build(redis: FakeRedis, warnings: string[] = []) {
  const app = Fastify();
  // Capture warnings the store logs through app.log.
  app.log.warn = ((_details: unknown, message?: string) => {
    if (message) {
      warnings.push(message);
    }
  }) as typeof app.log.warn;
  await registerErrorHandler(app);
  await registerRateLimit(app, { redis });
  const limited = { config: { rateLimit: { max: 2, timeWindow: "1 minute" } } };
  app.post("/login", limited, async () => ({ success: true, data: "login", error: null }));
  app.post("/reset", limited, async () => ({ success: true, data: "reset", error: null }));
  app.get("/open", async () => ({ success: true, data: "open", error: null }));
  return app;
}

const hit = (app: Awaited<ReturnType<typeof build>>, url: string, ip = "10.0.0.1") =>
  app.inject({ method: url === "/open" ? "GET" : "POST", url, remoteAddress: ip });

describe("parseRateLimitReply", () => {
  it("reads {current, ttl} and rejects anything else", () => {
    expect(parseRateLimitReply([3, 41000])).toEqual({ current: 3, ttl: 41000 });
    expect(() => parseRateLimitReply(null)).toThrow();
    expect(() => parseRateLimitReply([1])).toThrow();
    expect(() => parseRateLimitReply(["x", "y"])).toThrow();
  });
});

describe("Redis-backed rate limiting", () => {
  it("returns 429 RATE_LIMITED in the envelope once the route limit is exceeded", async () => {
    const redis = new FakeRedis();
    const app = await build(redis);

    expect((await hit(app, "/login")).statusCode).toBe(200);
    expect((await hit(app, "/login")).statusCode).toBe(200);
    const blocked = await hit(app, "/login");
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual({
      success: false,
      data: null,
      error: { code: "RATE_LIMITED", message: "Too many requests" },
    });
  });

  it("shares counters between two API instances", async () => {
    const redis = new FakeRedis();
    const first = await build(redis);
    const second = await build(redis);

    expect((await hit(first, "/login")).statusCode).toBe(200);
    expect((await hit(second, "/login")).statusCode).toBe(200);
    // Third request overall, on either instance, is over the limit of 2.
    expect((await hit(first, "/login")).statusCode).toBe(429);
    expect((await hit(second, "/login")).statusCode).toBe(429);
  });

  it("counts each route and each client separately", async () => {
    const redis = new FakeRedis();
    const app = await build(redis);

    await hit(app, "/login");
    await hit(app, "/login");
    expect((await hit(app, "/login")).statusCode).toBe(429);
    // A different route and a different client are unaffected.
    expect((await hit(app, "/reset")).statusCode).toBe(200);
    expect((await hit(app, "/login", "10.0.0.2")).statusCode).toBe(200);

    const keys = [...redis.counters.keys()];
    expect(keys.every((key) => key.startsWith(RATE_LIMIT_KEY_PREFIX))).toBe(true);
    expect(keys.some((key) => key.includes("POST/login") && key.endsWith("10.0.0.1"))).toBe(true);
    expect(keys.some((key) => key.includes("POST/reset") && key.endsWith("10.0.0.1"))).toBe(true);
    expect(keys.some((key) => key.includes("POST/login") && key.endsWith("10.0.0.2"))).toBe(true);
  });

  it("uses the route's window in milliseconds", async () => {
    const redis = new FakeRedis();
    const app = await build(redis);
    await hit(app, "/login");
    expect(redis.calls[0]?.windowMs).toBe(60_000);
  });

  it("allows the window to restart after it expires", async () => {
    const redis = new FakeRedis();
    const app = await build(redis);
    await hit(app, "/login");
    await hit(app, "/login");
    expect((await hit(app, "/login")).statusCode).toBe(429);
    redis.now += 60_001;
    expect((await hit(app, "/login")).statusCode).toBe(200);
  });

  it("does not touch routes without a rate limit", async () => {
    const redis = new FakeRedis();
    const app = await build(redis);
    for (let i = 0; i < 5; i += 1) {
      expect((await hit(app, "/open")).statusCode).toBe(200);
    }
    expect(redis.calls).toHaveLength(0);
  });

  it("lets requests through and logs when Redis is unavailable", async () => {
    const redis = new FakeRedis();
    const warnings: string[] = [];
    const app = await build(redis, warnings);
    redis.failing = true;

    for (let i = 0; i < 4; i += 1) {
      expect((await hit(app, "/login")).statusCode).toBe(200);
    }
    expect(warnings.filter((message) => message === "rate_limit_store_failed")).toHaveLength(4);
  });
});

describe("in-memory fallback (no Redis passed)", () => {
  it("still enforces the limit within one process", async () => {
    const app = Fastify();
    await registerErrorHandler(app);
    await registerRateLimit(app);
    app.post("/login", { config: { rateLimit: { max: 1, timeWindow: "1 minute" } } }, async () => ({
      success: true,
      data: null,
      error: null,
    }));
    expect((await app.inject({ method: "POST", url: "/login" })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/login" })).statusCode).toBe(429);
  });
});
