import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { isValidTimeZone } from "../../lib/timezone.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { ProfileService, registerProfileRoutes, type ProfileRecord, type ProfileRepository } from "./profile.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

class FakeProfileRepo implements ProfileRepository {
  users = new Map<string, ProfileRecord>([
    ["user-a", { id: "user-a", email: "a@acme.example", name: "A", timezone: "UTC" }],
    ["user-b", { id: "user-b", email: "b@acme.example", name: "B", timezone: "UTC" }],
  ]);

  async findProfile(userId: string) {
    return this.users.get(userId) ?? null;
  }

  async updateTimezone(userId: string, timezone: string) {
    const user = this.users.get(userId);
    if (!user) {
      return null;
    }
    user.timezone = timezone;
    return user;
  }
}

/** Authenticates from an `x-test-user` header; rejects when it is absent. */
async function build(repo: FakeProfileRepo) {
  const app = Fastify();
  await registerErrorHandler(app);
  const guards = {
    authenticate: async (request: { headers: Record<string, unknown>; authUser?: unknown }) => {
      const userId = request.headers["x-test-user"];
      if (typeof userId !== "string") {
        const { AppError, ErrorCode } = await import("../../errors.js");
        throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
      }
      request.authUser = {
        userId,
        email: "",
        name: "",
        isPlatformSuperAdmin: false,
        jwtOrgId: null,
        memberships: [],
      };
    },
  } as unknown as AuthGuards;
  await registerProfileRoutes(app, new ProfileService(repo), guards);
  return app;
}

describe("isValidTimeZone", () => {
  it("accepts IANA zones and rejects junk", () => {
    expect(isValidTimeZone("Asia/Kolkata")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone("x".repeat(80))).toBe(false);
  });
});

describe("profile routes", () => {
  it("rejects unauthenticated requests", async () => {
    const app = await build(new FakeProfileRepo());
    const res = await app.inject({ method: "PATCH", url: "/api/v1/me", payload: { timezone: "Asia/Kolkata" } });
    expect(res.statusCode).toBe(401);
  });

  it("returns the caller's own profile", async () => {
    const app = await build(new FakeProfileRepo());
    const res = await app.inject({ method: "GET", url: "/api/v1/me", headers: { "x-test-user": "user-a" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.user).toEqual({ id: "user-a", email: "a@acme.example", name: "A", timezone: "UTC" });
  });

  it("updates only the caller's time zone", async () => {
    const repo = new FakeProfileRepo();
    const app = await build(repo);
    const res = await app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { "x-test-user": "user-a" },
      payload: { timezone: "Asia/Kolkata" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.user.timezone).toBe("Asia/Kolkata");
    expect(repo.users.get("user-a")?.timezone).toBe("Asia/Kolkata");
    expect(repo.users.get("user-b")?.timezone).toBe("UTC");
  });

  it("rejects an invalid zone and unknown fields (no editing another user)", async () => {
    const repo = new FakeProfileRepo();
    const app = await build(repo);
    const bad = await app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { "x-test-user": "user-a" },
      payload: { timezone: "Not/AZone" },
    });
    expect(bad.statusCode).toBe(400);
    const extra = await app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { "x-test-user": "user-a" },
      payload: { timezone: "Asia/Kolkata", userId: "user-b" },
    });
    expect(extra.statusCode).toBe(400);
    expect(repo.users.get("user-b")?.timezone).toBe("UTC");
    expect(repo.users.get("user-a")?.timezone).toBe("UTC");
  });
});
