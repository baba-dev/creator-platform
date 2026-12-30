import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/learn/queries", () => ({
  learnOrigin: () => new URL(process.env.APP_URL ?? "").origin,
}));

import robots, { dynamic } from "./robots";

afterEach(() => vi.unstubAllEnvs());

describe("robots.txt", () => {
  it("resolves the sitemap from the running deployment, not the build", () => {
    // CI builds with APP_URL=http://localhost:3000, so prerendering leaks it.
    expect(dynamic).toBe("force-dynamic");
    vi.stubEnv("APP_URL", "https://creator.aiwamediagroup.com");
    expect(robots().sitemap).toBe(
      "https://creator.aiwamediagroup.com/sitemap.xml",
    );
  });
});
