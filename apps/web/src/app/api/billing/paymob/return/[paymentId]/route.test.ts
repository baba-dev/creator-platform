import { expect, it, vi, afterEach } from "vitest";
const { session, find } = vi.hoisted(() => ({
  session: vi.fn(),
  find: vi.fn(),
}));
vi.mock("@/lib/request-auth", () => ({ getRequestSession: session }));
vi.mock("@aiwa/db", () => ({ db: { onlinePayment: { findFirst: find } } }));
import { GET } from "./route";
afterEach(() => vi.resetAllMocks());
const paymentId = "c123456789012345678901234";
const request = () =>
  GET(
    new Request(
      "https://example.org/api/billing/paymob/return/" +
        paymentId +
        "?success=true&hmac=private&next=https://other.example.org",
    ),
    { params: Promise.resolve({ paymentId }) },
  );
it("scopes the return to an active organization owned by this session and discards all provider query values", async () => {
  session.mockResolvedValue({ user: { id: "me" } });
  find.mockResolvedValue({ organization: { slug: "studio" } });
  const res = await request();
  expect(find).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        id: paymentId,
        organization: { ownerUserId: "me", status: "ACTIVE" },
      },
    }),
  );
  const url = new URL(res.headers.get("location")!);
  expect(url.pathname + url.search).toBe(
    "/app/studio/billing?payment=" + paymentId,
  );
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(res.status).toBe(303);
});
it("returns no payment details for another workspace", async () => {
  session.mockResolvedValue({ user: { id: "other" } });
  find.mockResolvedValue(null);
  expect(new URL((await request()).headers.get("location")!).pathname).toBe(
    "/app",
  );
});
it("requires sign-in before looking up a reference", async () => {
  session.mockResolvedValue(null);
  expect(new URL((await request()).headers.get("location")!).pathname).toBe(
    "/sign-in",
  );
  expect(find).not.toHaveBeenCalled();
});
