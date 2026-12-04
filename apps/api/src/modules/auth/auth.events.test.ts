import { describe, expect, it } from "vitest";
import {
  buildPasswordResetRequestedEvent,
  createRedisAuthEventPublisher,
} from "./auth.events.js";

describe("Redis auth event publisher", () => {
  it("XADDs password_reset_requested JSON onto pm.events", async () => {
    const writes: { key: string; id: string; message: Record<string, string> }[] = [];
    const publisher = createRedisAuthEventPublisher({
      async xAdd(key, id, message) {
        writes.push({ key, id, message });
        return "1-0";
      },
    });

    const input = {
      userId: "user-1",
      email: "admin-a@acme.example",
      resetToken: "reset-raw",
      expiresAt: new Date("2026-09-10T13:00:00.000Z"),
      occurredAt: new Date("2026-09-10T12:00:00.000Z"),
    };

    await publisher.passwordResetRequested(input);

    expect(writes).toHaveLength(1);
    expect(writes[0].key).toBe("pm.events");
    expect(writes[0].id).toBe("*");
    expect(JSON.parse(writes[0].message.data)).toEqual(
      buildPasswordResetRequestedEvent(input),
    );
    expect(JSON.parse(writes[0].message.data)).toMatchObject({
      name: "password_reset_requested",
      version: 1,
      payload: { resetToken: "reset-raw" },
    });
  });
});
