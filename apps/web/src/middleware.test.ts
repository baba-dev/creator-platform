import { describe, expect, it } from "vitest";
import { middleware, config } from "./middleware";

describe("Security headers middleware", () => {
  it("attaches all required security headers", () => {
    const res = middleware();
    const headers = res.headers;

    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(headers.get("Permissions-Policy")).toContain("camera=()");

    const csp = headers.get("Content-Security-Policy");
    expect(csp).toContain("media-src 'self' blob:");
    expect(csp).toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-src https://challenges.cloudflare.com");
    expect(csp).toContain("https://challenges.cloudflare.com");
    expect(headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
  });

  it("configures a matcher that excludes static Next.js assets", () => {
    expect(config.matcher).toBeDefined();
    expect(config.matcher.length).toBeGreaterThan(0);
    const pattern = config.matcher[0];
    expect(pattern).toContain("_next/static");
    expect(pattern).toContain("_next/image");
    expect(pattern).toContain("favicon.ico");
  });

  it("lets large uploads bypass the 10 MB middleware body limit", () => {
    const pattern = new RegExp(`^${config.matcher[0]}$`);
    for (const path of [
      "/api/assets/upload",
      "/api/assets/media-upload",
      "/api/assets/references",
      "/api/admin/learn/media",
    ])
      expect(pattern.test(path), path).toBe(false);
    for (const path of [
      "/",
      "/learn",
      "/app/workspace/video",
      "/api/assets/abc123",
      "/api/learn/media/abc123",
      "/api/generations",
    ])
      expect(pattern.test(path), path).toBe(true);
  });
});
