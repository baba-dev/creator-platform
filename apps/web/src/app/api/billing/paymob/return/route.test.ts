import { afterEach, expect, it, vi } from "vitest";
import { GET } from "./route";

afterEach(() => vi.unstubAllEnvs());

it("uses the public app origin behind the staging proxy and drops callback parameters", () => {
  vi.stubEnv("APP_URL", "https://creator.example.org");
  const response = GET(
    new Request(
      "https://localhost:3000/api/billing/paymob/return?success=true&hmac=private",
    ),
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(
    "https://creator.example.org/app",
  );
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
});
