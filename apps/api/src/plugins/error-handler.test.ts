import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerErrorHandler } from "./error-handler.js";

async function build() {
  const app = Fastify({ bodyLimit: 64 });
  await registerErrorHandler(app);
  app.post("/echo", async (request) => ({ success: true, data: request.body, error: null }));
  app.get("/boom", async () => {
    throw new Error("kaboom");
  });
  return app;
}

describe("error handler", () => {
  it("returns 400 VALIDATION_ERROR (not 500) for malformed JSON", async () => {
    const app = await build();
    const res = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: "{bad json",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      success: false,
      data: null,
      error: { code: "VALIDATION_ERROR", message: "Request could not be processed" },
    });
  });

  it("returns 413 PAYLOAD_TOO_LARGE in the envelope", async () => {
    const app = await build();
    const res = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ value: "x".repeat(200) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("returns 415 UNSUPPORTED_MEDIA_TYPE in the envelope", async () => {
    const app = await build();
    const res = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/xml" },
      payload: "<a/>",
    });
    expect(res.statusCode).toBe(415);
    expect(res.json().error.code).toBe("UNSUPPORTED_MEDIA_TYPE");
  });

  it("returns the envelope with ROUTE_NOT_FOUND for unknown routes", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      success: false,
      data: null,
      error: { code: "ROUTE_NOT_FOUND", message: "Route not found" },
    });
  });

  it("still returns 500 INTERNAL_ERROR for unexpected errors", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/boom" });
    expect(res.statusCode).toBe(500);
    expect(res.json().error.code).toBe("INTERNAL_ERROR");
  });
});
