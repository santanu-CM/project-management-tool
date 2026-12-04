import { describe, expect, it } from "vitest";
import { createSafePublisher } from "./safe-publisher.js";

describe("createSafePublisher", () => {
  it("passes calls through when publishing succeeds", async () => {
    const seen: string[] = [];
    const safe = createSafePublisher(
      { taskUpdated: async (input: { id: string }) => void seen.push(input.id) },
      () => {
        throw new Error("should not log");
      },
    );
    await safe.taskUpdated({ id: "t1" });
    expect(seen).toEqual(["t1"]);
  });

  it("logs and swallows a publish failure instead of throwing", async () => {
    const failures: { event: string; message: string }[] = [];
    const safe = createSafePublisher(
      {
        commentAdded: async () => {
          throw new Error("redis down");
        },
      },
      (meta, error) => failures.push({ event: meta.event, message: (error as Error).message }),
    );
    await expect(safe.commentAdded()).resolves.toBeUndefined();
    expect(failures).toEqual([{ event: "commentAdded", message: "redis down" }]);
  });
});
