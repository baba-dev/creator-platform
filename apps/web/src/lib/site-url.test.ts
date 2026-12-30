import { describe, expect, it } from "vitest";

import { siteOrigin } from "./site-url";

describe("public site origin", () => {
  it("uses the deployment's own address at runtime", () => {
    expect(siteOrigin({ APP_URL: "https://staging.example.com/path" })).toBe(
      "https://staging.example.com",
    );
    expect(siteOrigin({ APP_URL: "http://localhost:3000" })).toBe(
      "http://localhost:3000",
    );
  });

  it("never prerenders the build machine's loopback address", () => {
    for (const APP_URL of [
      undefined,
      "http://localhost:3000",
      "http://127.0.0.1:3000",
    ])
      expect(
        siteOrigin({ APP_URL, NEXT_PHASE: "phase-production-build" }),
      ).toBe("https://creator.aiwamediagroup.com");
  });
});
