import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig production guards", () => {
  it("rejects a missing JWT_SECRET in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/JWT_SECRET/);
  });

  it("rejects the placeholder secrets shipped in code and .env.example", () => {
    for (const secret of ["dev-only-change-me", "replace-me-before-running-api"]) {
      expect(() => loadConfig({ NODE_ENV: "production", JWT_SECRET: secret })).toThrow(/JWT_SECRET/);
    }
  });

  it("rejects a short JWT_SECRET in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production", JWT_SECRET: "short-secret" })).toThrow(
      /at least 32/,
    );
  });

  it("accepts a long random secret in production", () => {
    const config = loadConfig({ NODE_ENV: "production", JWT_SECRET: "x".repeat(48) });
    expect(config.jwtSecret).toHaveLength(48);
  });

  it("keeps development defaults working and trustProxy off unless enabled", () => {
    const config = loadConfig({});
    expect(config.trustProxy).toBe(false);
    expect(config.eventStreamMaxLen).toBe(100_000);
    expect(loadConfig({ TRUST_PROXY: "true" }).trustProxy).toBe(true);
  });
});
