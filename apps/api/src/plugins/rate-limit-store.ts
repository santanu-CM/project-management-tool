/**
 * Redis-backed store for @fastify/rate-limit, built on the node-redis client
 * the API already uses (the plugin's built-in Redis store needs ioredis).
 *
 * Counters live in Redis, so every API instance shares them: the limits hold
 * when the API runs as two or more processes behind the proxy, and survive a
 * restart. One atomic script per request: INCR, start the window on the first
 * hit, and report the remaining window.
 */

type RedisScriptClient = {
  eval: (script: string, options: { keys: string[]; arguments: string[] }) => Promise<unknown>;
};

type StoreLogger = {
  warn: (details: Record<string, unknown>, message: string) => void;
};

type IncrCallback = (error: Error | null, result?: { current: number; ttl: number }) => void;

type StoreOptions = {
  /** Window in milliseconds (the plugin always passes a number to stores). */
  timeWindow?: unknown;
  routeInfo?: { method?: string | string[]; url?: string };
};

const DEFAULT_WINDOW_MS = 60_000;

function windowMs(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

export const RATE_LIMIT_KEY_PREFIX = "pm.ratelimit:";

/**
 * KEYS[1] = counter key, ARGV[1] = window in ms.
 * Returns {current, ttlMs}. A counter that somehow has no expiry is given one,
 * so a key can never block a client forever.
 */
export const RATE_LIMIT_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
local ttl
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
else
  ttl = redis.call('PTTL', KEYS[1])
  if ttl < 0 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
    ttl = tonumber(ARGV[1])
  end
end
return {current, ttl}
`;

export function parseRateLimitReply(reply: unknown): { current: number; ttl: number } {
  if (!Array.isArray(reply) || reply.length < 2) {
    throw new Error("rate limit script returned an unexpected reply");
  }
  const current = Number(reply[0]);
  const ttl = Number(reply[1]);
  if (!Number.isFinite(current) || !Number.isFinite(ttl)) {
    throw new Error("rate limit script returned non-numeric values");
  }
  return { current, ttl };
}

/**
 * Returns a store class bound to `redis`. The plugin instantiates it once
 * (`new Store(globalOptions)`) and calls `child(routeOptions)` per route, so
 * each route keeps its own counter per client.
 */
export function createRedisRateLimitStore(redis: RedisScriptClient, log?: StoreLogger) {
  return class RedisRateLimitStore {
    readonly prefix: string;
    readonly timeWindow: number;

    constructor(options?: StoreOptions, prefix: string = RATE_LIMIT_KEY_PREFIX) {
      this.prefix = prefix;
      this.timeWindow = windowMs(options?.timeWindow, DEFAULT_WINDOW_MS);
    }

    /**
     * The plugin passes the resolved window as a third argument at runtime
     * (its typings only declare two); fall back to this route's configured
     * window when it is absent.
     */
    incr(key: string, callback: IncrCallback, timeWindow?: number): void {
      redis
        .eval(RATE_LIMIT_SCRIPT, {
          keys: [this.prefix + key],
          arguments: [String(windowMs(timeWindow, this.timeWindow))],
        })
        .then((reply) => callback(null, parseRateLimitReply(reply)))
        .catch((error: unknown) => {
          // With skipOnError the plugin lets the request through; make the
          // lost protection visible instead of silent.
          log?.warn({ err: error }, "rate_limit_store_failed");
          callback(error instanceof Error ? error : new Error(String(error)));
        });
    }

    /** `routeOptions` is the plugin's merged per-route options object. */
    child(routeOptions: object): RedisRateLimitStore {
      const options: StoreOptions = routeOptions;
      const method = options.routeInfo?.method;
      const methodPart = Array.isArray(method) ? method.join(",") : (method ?? "");
      const url = options.routeInfo?.url ?? "";
      return new RedisRateLimitStore(
        { timeWindow: windowMs(options.timeWindow, this.timeWindow) },
        `${RATE_LIMIT_KEY_PREFIX}${methodPart}${url}:`,
      );
    }
  };
}
