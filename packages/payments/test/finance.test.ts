import { randomInt, randomUUID } from "node:crypto";
import { it, expect, vi } from "vitest";
import { db } from "@aiwa/db";
import {
  gatewayDiagnostics,
  inquire,
  requestInquiry,
  processInquiry,
} from "../src/inquiry";
import {
  financeRows,
  financeSummary,
  recordFinanceReview,
} from "../src/finance";
import { receivePaymobEvent, recoverInbox } from "../src/online-payments";

const config = {
  mode: "live" as const,
  secretKey: "fixture",
  publicKey: "fixture",
  hmacSecret: "fixture",
  integrationIds: [11],
  apiKey: "fixture",
  owner: "1234",
  appOrigin: "https://example.org",
};
const order = randomInt(10000000, 999999999999);
const evidence = {
  order: { id: order, merchant_order_id: "ref" },
  owner: 1234,
  id: order + 1,
  integration_id: 11,
  is_live: true,
  amount_cents: 5000,
  currency: "OMR",
  is_standalone_payment: true,
  has_parent_transaction: false,
  is_refunded: false,
  is_voided: false,
  is_auth: false,
  is_capture: false,
  is_refund: false,
  is_void: false,
  is_internal_refund: false,
  is_cashout: false,
  refunded_amount_cents: 0,
  pending: false,
  success: true,
  error_occured: false,
};
function provider(payload: object) {
  return vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(init?.redirect).toBe("error");
    expect(init?.method).toBe("POST");
    if (String(url) === "https://oman.paymob.com/api/auth/tokens")
      return Response.json({ token: "scoped" });
    expect(url).toBe(
      "https://oman.paymob.com/api/ecommerce/orders/transaction_inquiry",
    );
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer scoped",
    );
    return Response.json(payload);
  });
}
const fixture = {
  id: "ref",
  mode: "live",
  integrationIds: ["11"],
  providerOrderId: String(order),
  amountBaisa: 5000n,
  currency: "OMR",
} as Parameters<typeof inquire>[1];
it("accepts an exact order match only and redacts transport failures", async () => {
  const fetcher = provider(evidence);
  expect(await inquire(config, fixture, fetcher)).toMatchObject({
    outcome: "PAID",
    amountBaisa: 5000n,
  });
  expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
    auth_token: "scoped",
    order_id: String(order),
  });
  expect(
    await inquire(config, fixture, async () => {
      throw Error("private token");
    }),
  ).toBe("UNAVAILABLE");
  expect(
    await inquire(
      config,
      fixture,
      async () => new Response("secret", { status: 403 }),
    ),
  ).toBe("UNAVAILABLE");
});
it.each([
  { owner: 987 },
  { is_live: false },
  { order: { id: order } },
  { order: { id: order + 1, merchant_order_id: "ref" } },
  { integration_id: 12 },
  { currency: "USD" },
  { amount_cents: 1 },
  { amount_cents: "5000" },
  { is_auth: true },
  { pending: true },
  { is_refunded: true },
  { is_void: true },
  { refunded_amount_cents: 1 },
  { success: false },
  { error_occured: true },
  { has_parent_transaction: true },
  { is_standalone_payment: undefined },
])("never grants on incomplete or conflicting evidence %j", async (patch) => {
  expect(
    typeof (await inquire(
      config,
      fixture,
      provider({ ...evidence, ...patch }),
    )),
  ).toBe("string");
});
it("does not serialize credentials in diagnostics", () => {
  const diagnostics = gatewayDiagnostics({
    PAYMOB_ENABLED: "true",
    PAYMOB_API_KEY: "sensitive",
    PAYMOB_INQUIRY_ENABLED: "true",
    PAYMOB_HMAC_SECRET: "sensitive",
  } as NodeJS.ProcessEnv);
  expect(diagnostics.checkout).toBe("Invalid configuration");
  expect(JSON.stringify(diagnostics)).not.toContain("sensitive");
});

it.runIf(
  process.env.GENERATION_INTEGRATION_TEST === "true" &&
    process.env.APP_ENV !== "production",
)(
  "leases recovery once, audits requests and detects discrepancies without regranting",
  async () => {
    const key = randomUUID();
    const user = await db.user.create({
      data: { email: key + "@example.org", name: "Test" },
    });
    const org = await db.organization.create({
      data: { ownerUserId: user.id, name: key, slug: key },
    });
    const organizationId = org.id;
    const data = {
      organizationId,
      createdById: user.id,
      idempotencyKey: key,
      amountBaisa: 5000n,
      mode: "live",
      status: "PENDING" as const,
      integrationIds: ["11"],
      providerOrderId: String(order),
    };
    const p = await db.onlinePayment.create({ data });
    const req = {
      paymentId: p.id,
      id: randomUUID(),
      actorId: user.id,
      reason: "CUSTOMER_QUERY" as const,
    };
    const event = {
      signature: key,
      transactionId: String(order + 1),
      orderId: String(order),
      integrationId: "11",
      outcome: "PAID" as const,
      amountBaisa: 5000n,
      currency: "OMR",
    };
    try {
      for (const [name, value] of Object.entries({
        PAYMOB_ENABLED: "true",
        PAYMOB_MODE: "live",
        APP_ENV: "production",
        PAYMOB_LIVE_ENABLED: "true",
        PAYMOB_OMR_BAISA_CONFIRMED: "true",
        PAYMOB_CARD_INTEGRATION_ID: "11",
        PAYMOB_PUBLIC_KEY: "pk_live_fixture",
        PAYMOB_SECRET_KEY: "sk_live_fixture",
        PAYMOB_HMAC_SECRET: "fixture",
        PAYMOB_API_KEY: "fixture",
        PAYMOB_INQUIRY_OWNER_ID: "1234",
        PAYMOB_INQUIRY_ENABLED: "true",
        APP_URL: config.appOrigin,
      }))
        vi.stubEnv(name, value);
      expect(await requestInquiry(req)).toBe("accepted");
      expect(await requestInquiry(req)).toBe("accepted");
      expect(await requestInquiry({ ...req, reason: "DUPLICATE_CHECK" })).toBe(
        "conflict",
      );
      expect(await requestInquiry({ ...req, id: randomUUID() })).toBe("busy");
      const payload = {
        ...evidence,
        order: { ...evidence.order, merchant_order_id: p.id },
      };
      const fetcher = provider(payload);
      const results = await Promise.all([
        processInquiry(config, req.id, fetcher),
        processInquiry(config, req.id, fetcher),
      ]);
      expect(results).toContain("RECOVERED");
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(await receivePaymobEvent(config, event)).toBe("recorded");
      expect(await db.auditEvent.count({ where: { requestId: req.id } })).toBe(
        2,
      );
      expect(await financeSummary({ q: key })).toMatchObject({
        gross: "5000",
        credits: "5000",
        exceptions: "0",
      });
      const review = {
        ...req,
        id: randomUUID(),
        kind: "online" as const,
        reason: "ESCALATED" as const,
      };
      expect(await recordFinanceReview(review)).toBe(false);
      const duplicate = { ...req, id: randomUUID() };
      await requestInquiry(duplicate);
      await processInquiry(
        config,
        duplicate.id,
        provider({ ...payload, id: order + 2 }),
      );
      expect(
        (await financeRows({ q: key, exceptions: true }, 5))[0]?.issues,
      ).toContain("Duplicate charge");
      expect(await recordFinanceReview(review)).toBe(true);
      expect(await recordFinanceReview(review)).toBe(true);
      expect(await recordFinanceReview({ ...review, reason: "REVIEWED" })).toBe(
        false,
      );
      expect(
        await db.auditEvent.count({ where: { requestId: review.id } }),
      ).toBe(1);
      expect(await db.ledgerEntry.count({ where: { referenceId: p.id } })).toBe(
        1,
      );
      await db.onlinePayment.update({
        where: { id: p.id },
        data: { creditsGranted: 4999n },
      });
      expect((await financeRows({ id: p.id }, 1))[0]?.issues).toContain(
        "Ledger mismatch",
      );
      const unknown = await db.onlinePayment.create({
        data: {
          ...data,
          providerOrderId: null,
          idempotencyKey: randomUUID(),
          status: "UNKNOWN",
          mode: "test",
        },
      });
      const test = { ...config, mode: "test" as const };
      const check = await db.paymentInquiry.create({
        data: {
          paymentId: unknown.id,
          id: randomUUID(),
          reason: "SCHEDULED",
          openPaymentId: unknown.id,
        },
      });
      const byRef = provider({
        ...payload,
        is_live: false,
        id: order + 4,
        order: { id: order + 3, merchant_order_id: unknown.id },
      });
      expect(await processInquiry(test, check.id, byRef)).toBe("RECOVERED");
      expect(
        JSON.parse(String(byRef.mock.calls[1]?.[1]?.body)).merchant_order_id,
      ).toBe(unknown.id);
      expect(await financeSummary({ q: key, channel: "test" })).toMatchObject({
        gross: "0",
        credits: "0",
        testCount: "1",
        exceptions: "0",
      });
      const early = {
        ...event,
        orderId: String(order + 5),
        transactionId: String(order + 6),
        signature: key + "early",
      };
      expect(await receivePaymobEvent(config, early)).toBe("unmatched");
      expect((await financeRows({ q: early.orderId }, 2))[0]?.issues).toBe(
        "Unmatched callback",
      );
      await db.onlinePayment.create({
        data: {
          ...data,
          providerOrderId: early.orderId,
          idempotencyKey: randomUUID(),
        },
      });
      await recoverInbox(config);
      expect((await financeRows({ q: early.orderId }, 2))[0]?.state).toBe(
        "PAID",
      );
      const m = await db.manualPayment.create({
        data: {
          organizationId,
          createdById: user.id,
          idempotencyKey: key,
          method: "CHEQUE",
          status: "PENDING",
          receivedAt: new Date(),
          amountBaisa: 3000n,
        },
      });
      expect(await financeRows({ q: key, method: "CASH" }, 10)).toHaveLength(0);
      expect((await financeRows({ q: key, method: "CHEQUE" }, 1))[0]?.id).toBe(
        m.id,
      );
      expect(await financeSummary({ q: key })).toMatchObject({
        gross: "10000",
        manual: "0",
        settled: "2",
      });
    } finally {
      vi.unstubAllEnvs();
      await db.$transaction([
        db.paymobInbox.deleteMany({
          where: { fingerprint: { startsWith: key } },
        }),
        db.paymentInquiry.deleteMany({
          where: { payment: { organizationId } },
        }),
        db.onlinePaymentEvent.deleteMany({
          where: { payment: { organizationId } },
        }),
        db.onlinePayment.deleteMany({ where: { organizationId } }),
        db.manualPayment.deleteMany({ where: { organizationId } }),
        db.ledgerEntry.deleteMany({ where: { wallet: { organizationId } } }),
        db.wallet.deleteMany({ where: { organizationId } }),
        db.auditEvent.deleteMany({ where: { organizationId } }),
        db.organization.delete({ where: { id: organizationId } }),
        db.user.delete({ where: { id: user.id } }),
      ]);
    }
  },
  20000,
);
