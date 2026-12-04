import { describe, expect, it } from "vitest";
import { sanitizeDescriptionHtml } from "./html.js";

describe("sanitizeDescriptionHtml", () => {
  it("strips script tags and javascript URLs", () => {
    const cleaned = sanitizeDescriptionHtml(
      `<p>Hi<script>alert(1)</script></p><p><a href="javascript:alert(1)">x</a></p>`,
    );
    expect(cleaned).not.toContain("script");
    expect(cleaned).not.toContain("javascript:");
    expect(cleaned).toContain("Hi");
  });

  it("keeps bold, lists, http links, and text-align", () => {
    const cleaned = sanitizeDescriptionHtml(
      `<p style="text-align:center"><strong>Note</strong></p><ul><li>One</li></ul><p><a href="https://example.com">ex</a></p>`,
    );
    expect(cleaned).toContain("<strong>Note</strong>");
    expect(cleaned).toContain("<ul>");
    expect(cleaned).toContain("https://example.com");
    expect(cleaned).toContain("text-align:center");
  });

  it("collapses empty markup to an empty string", () => {
    expect(sanitizeDescriptionHtml("<p></p>")).toBe("");
    expect(sanitizeDescriptionHtml("   ")).toBe("");
  });
});
