import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { parseAllowedOrigins, registerCors } from "./cors.js";

const ALLOWED = "https://pm.example.com";

async function build(origins: string[]) {
  const app = Fastify();
  await registerCors(app, origins);
  app.get("/api/v1/thing", async () => ({ success: true, data: "ok", error: null }));
  return app;
}

describe("parseAllowedOrigins", () => {
  it("returns an empty list when unset or blank", () => {
    expect(parseAllowedOrigins(undefined)).toEqual([]);
    expect(parseAllowedOrigins("  ,  ")).toEqual([]);
  });

  it("parses, trims and de-duplicates exact origins", () => {
    expect(
      parseAllowedOrigins(" https://pm.example.com , http://localhost:5173,https://pm.example.com"),
    ).toEqual(["https://pm.example.com", "http://localhost:5173"]);
  });

  it("rejects wildcards, paths, trailing slashes and non-http schemes", () => {
    for (const bad of ["*", "https://pm.example.com/", "https://pm.example.com/app", "ftp://pm.example.com", "pm.example.com"]) {
      expect(() => parseAllowedOrigins(bad), bad).toThrow(/CORS_ALLOWED_ORIGINS/);
    }
  });

  it("is wired into loadConfig", () => {
    expect(loadConfig({}).corsAllowedOrigins).toEqual([]);
    expect(loadConfig({ CORS_ALLOWED_ORIGINS: ALLOWED }).corsAllowedOrigins).toEqual([ALLOWED]);
    expect(() => loadConfig({ CORS_ALLOWED_ORIGINS: "*" })).toThrow(/CORS_ALLOWED_ORIGINS/);
  });
});

describe("CORS", () => {
  it("sends no CORS headers at all when no origins are configured", async () => {
    const app = await build([]);
    const res = await app.inject({ method: "GET", url: "/api/v1/thing", headers: { origin: "https://evil.example" } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("allows a configured origin", async () => {
    const app = await build([ALLOWED]);
    const res = await app.inject({ method: "GET", url: "/api/v1/thing", headers: { origin: ALLOWED } });
    expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED);
    // Bearer-token API: cookies/credentials are never enabled.
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("does not allow an origin that is not on the list", async () => {
    const app = await build([ALLOWED]);
    for (const origin of ["https://evil.example", "https://pm.example.com.evil.example", "http://pm.example.com"]) {
      const res = await app.inject({ method: "GET", url: "/api/v1/thing", headers: { origin } });
      expect(res.headers["access-control-allow-origin"], origin).toBeUndefined();
    }
  });

  it("answers the preflight for an allowed origin with the API's methods and headers", async () => {
    const app = await build([ALLOWED]);
    const res = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/thing",
      headers: {
        origin: ALLOWED,
        "access-control-request-method": "PATCH",
        "access-control-request-headers": "authorization,content-type,x-org-id",
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED);
    expect(String(res.headers["access-control-allow-methods"])).toContain("PATCH");
    const allowedHeaders = String(res.headers["access-control-allow-headers"]).toLowerCase();
    for (const header of ["authorization", "content-type", "x-org-id"]) {
      expect(allowedHeaders).toContain(header);
    }
  });

  it("gives a disallowed origin no permission on preflight", async () => {
    const app = await build([ALLOWED]);
    const res = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/thing",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
