import { randomUUID } from "node:crypto";
import { it, expect, beforeEach, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  documents: vi.fn(),
  pdf: vi.fn(),
  trusted: vi.fn(),
  limit: vi.fn(),
  check: vi.fn(),
  review: vi.fn(),
  rows: vi.fn(),
  cases: vi.fn(),
  events: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@/lib/request-auth", () => ({ getRequestSession: mocks.session }));
vi.mock("@/lib/request-security", () => ({
  hasTrustedMutationOrigin: mocks.trusted,
}));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: () => ({ check: mocks.limit }),
}));
vi.mock("@aiwa/db", () => ({ db: { auditEvent: { create: mocks.audit } } }));
vi.mock("@aiwa/payments", () => ({
  financeRows: mocks.rows,
  billingAction: mocks.documents,
  downloadReceipt: mocks.pdf,
  actions: ["CHECK", "APPROVE"],
  caseKinds: ["REFUND"],
  reasons: ["WRITTEN_AGREEMENT"],
  managePaymentCase: mocks.cases,
  adjustmentEvents: mocks.events,
  requestInquiry: mocks.check,
  recordFinanceReview: mocks.review,
  inquiryReasons: ["CUSTOMER_QUERY"],
}));
import { POST as documents } from "./documents/route";
import { GET as pdf } from "../../organizations/[organizationId]/billing/documents/[id]/route";
import { POST } from "./reconcile/route";
vi.mock("@/lib/finance-report", () => import("../../../../lib/finance-report"));
vi.mock("@/lib/format-baisa", () => import("../../../../lib/format-baisa"));
vi.mock("@/lib/csv", () => import("../../../../lib/csv"));
import { GET } from "./export/route";
import { POST as casePost } from "./cases/route";
import { GET as exportEvents } from "./cases/export/route";
const url = "https://example.org/api/admin/payments/";
const input = {
  id: randomUUID(),
  reason: "CUSTOMER_QUERY",
  paymentId: "c" + "a".repeat(24),
};
function post(extra: object = {}) {
  return POST(
    new Request(url + "reconcile", {
      method: "POST",
      body: JSON.stringify({ ...input, ...extra }),
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({
    user: { platformRole: "FINANCE_ADMIN", id: "finance" },
  });
  mocks.trusted.mockReturnValue(true);
});
it("denies cross-origin, unauthenticated and read-only mutations", async () => {
  mocks.trusted.mockReturnValueOnce(false);
  expect((await post()).status).toBe(403);
  mocks.session.mockResolvedValueOnce(null);
  expect((await post()).status).toBe(403);
  mocks.session.mockResolvedValueOnce({
    user: { platformRole: "PLATFORM_ADMIN" },
  });
  expect((await post()).status).toBe(403);
  expect(mocks.check).not.toHaveBeenCalled();
});
it("never trusts actor or settlement data from the client", async () => {
  expect((await post({ actorId: "forged" })).status).toBe(400);
  expect((await post({ amount: 1, status: "PAID" })).status).toBe(400);
  mocks.limit.mockResolvedValueOnce(new Response(null, { status: 429 }));
  expect((await post()).status).toBe(429);
  expect(mocks.check).not.toHaveBeenCalled();
  mocks.check.mockResolvedValueOnce("accepted");
  expect((await post()).status).toBe(202);
  expect(mocks.check).toHaveBeenCalledWith({ ...input, actorId: "finance" });
});
it("keeps exception dispositions separate from inquiries", async () => {
  mocks.review.mockResolvedValueOnce(true);
  expect((await post({ reason: "REVIEWED", kind: "online" })).status).toBe(200);
  expect(mocks.review).toHaveBeenCalledOnce();
  expect(mocks.check).not.toHaveBeenCalled();
});
it("restricts export and audits the filtered download without retaining search terms", async () => {
  const download = () =>
    GET(new Request(url + "export?method=CHEQUE&q=private&page=4"));
  mocks.session.mockResolvedValueOnce({ user: { platformRole: "SUPPORT" } });
  expect((await download()).status).toBe(403);
  expect(mocks.rows).not.toHaveBeenCalled();
  mocks.rows.mockResolvedValueOnce([]);
  const response = await download();
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toMatch(/no-store/);
  expect(mocks.rows).toHaveBeenCalledWith(
    expect.objectContaining({ method: "CHEQUE", q: "private" }),
    10001,
  );
  expect(mocks.audit).toHaveBeenCalledOnce();
  expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain("private");
});

it("binds case mutations to finance sessions and rejects forged financial fields", async () => {
  const op = {
    action: "OPEN",
    key: randomUUID(),
    paymentId: input.paymentId,
    transactionId: "120",
    kind: "REFUND",
    reference: "agreement-1",
    amount: "1350",
    basis: "WRITTEN_AGREEMENT",
  };
  const send = (extra: object = {}) =>
    casePost(
      new Request(url + "cases", {
        method: "POST",
        body: JSON.stringify({ ...op, ...extra }),
      }),
    );
  mocks.trusted.mockReturnValueOnce(false);
  expect((await send()).status).toBe(403);
  mocks.session.mockResolvedValueOnce(null);
  expect((await send()).status).toBe(403);
  mocks.session.mockResolvedValueOnce({
    user: { platformRole: "PLATFORM_ADMIN" },
  });
  expect((await send()).status).toBe(403);
  for (const item of [
    { actorId: "x" },
    { approved: true },
    { credits: 1 },
    { amount: "1.35" },
    { reference: "https://example.org/secret" },
  ])
    expect((await send(item)).status).toBe(400);
  expect(mocks.cases).not.toHaveBeenCalled();
  expect((await send()).status).toBe(200);
  expect(mocks.cases).toHaveBeenCalledWith({ ...op, actorId: "finance" });
});
it("segregates test movements, escapes workspace formulas and audits adjustments exports", async () => {
  const download = (q: string) =>
    exportEvents(new Request(url + "cases/export" + q));
  mocks.session.mockResolvedValueOnce({ user: { platformRole: "SUPPORT" } });
  expect((await download("")).status).toBe(403);
  expect((await download("?channel=manual")).status).toBe(400);
  mocks.events.mockResolvedValueOnce([
    {
      id: "a",
      action: "CONFIRMED",
      state: "CONFIRMED",
      createdAt: new Date(),
      moneyDelta: 3500n,
      creditDelta: 3500n,
      holdDelta: -3500n,
      feeDelta: 0n,
      case: {
        kind: "EXTERNAL",
        id: "b",
        amountBaisa: 3500n,
        shortfall: 0n,
        charge: {
          mode: "live",
          funded: true,
          paymentId: "c",
          transactionId: "123",
          amountBaisa: 10000n,
          method: "Card",
          payment: { paidAt: new Date(), organization: { name: "=unsafe" } },
        },
      },
    },
  ]);
  const response = await download("");
  expect(response.headers.get("Cache-Control")).toMatch(/no-store/);
  const csv = await response.text();
  expect(csv).toContain("'=unsafe");
  expect(csv).toContain("3500,0,0,0,0,-3500,3500,-3500,0");
  expect(mocks.events).toHaveBeenCalledWith(undefined, undefined, "live");
  expect(mocks.audit).toHaveBeenCalledOnce();
  mocks.events.mockResolvedValueOnce(Array(10001));
  expect((await download("?channel=test")).status).toBe(422);
});

it("enforces MFA, permission, origin and strict document action fields", async () => {
  const data = {
    key: randomUUID(),
    channel: "manual",
    paymentId: input.paymentId,
    action: "RESEND",
    recordId: randomUUID(),
    reason: "OWNER_REQUEST",
  };
  const request = (extra: object = {}) =>
    documents(
      new Request(url + "documents", {
        method: "POST",
        body: JSON.stringify({ ...data, ...extra }),
      }),
    );
  expect((await request()).status).toBe(403);
  mocks.session.mockResolvedValueOnce({
    user: {
      id: "viewer",
      platformRole: "PLATFORM_ADMIN",
      twoFactorEnabled: true,
    },
  });
  expect((await request()).status).toBe(403);
  mocks.session.mockResolvedValue({
    user: {
      id: "finance",
      platformRole: "FINANCE_ADMIN",
      twoFactorEnabled: true,
    },
  });
  mocks.trusted.mockReturnValueOnce(false);
  expect((await request()).status).toBe(403);
  expect((await request({ to: "other@example.org" })).status).toBe(400);
  expect((await request({ amount: 10 })).status).toBe(400);
  expect(mocks.documents).not.toHaveBeenCalled();
  expect((await request()).status).toBe(200);
  expect(mocks.documents).toHaveBeenCalledWith({ ...data, actorId: "finance" });
});
it("binds a private PDF to the session identity and organization and hides unavailable references", async () => {
  const id = randomUUID(),
    organizationId = input.paymentId;
  const get = (ref: string = id) =>
    pdf(new Request(url), {
      params: Promise.resolve({ organizationId, id: ref }),
    });
  mocks.session.mockResolvedValueOnce(null);
  expect((await get()).status).toBe(404);
  expect((await get("invalid")).status).toBe(404);
  expect(mocks.pdf).not.toHaveBeenCalled();
  expect((await get()).status).toBe(404);
  expect(mocks.pdf).toHaveBeenCalledWith(organizationId, "finance", id);
  mocks.pdf.mockResolvedValueOnce(Buffer.from("pdf"));
  const response = await get();
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-disposition")).toContain(id + ".pdf");
  expect(response.headers.get("content-type")).toBe("application/pdf");
});
