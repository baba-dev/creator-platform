import { createHmac, randomUUID, randomInt } from "node:crypto";
import { db } from "@aiwa/db";
import { customerBilling } from "../src/customer-billing";
import { it, expect, vi } from "vitest";
import { receivePaymobEvent, startOnlinePayment } from "../src/online-payments";
import {
  verifyPaymobTransaction,
  type PaymobConfig,
  type VerifiedPaymobTransaction,
} from "../src/paymob";

const config: PaymobConfig = {
  mode: "live",
  secretKey: "fixture",
  publicKey: "fixture",
  hmacSecret: "fixture",
  integrationIds: [11],
  appOrigin: "https://example.org",
};
const billing = {
  first_name: "Test",
  last_name: "Owner",
  phone_number: "+96891234567",
  email: "owner@example.org",
  country: "OMN",
  city: "Muscat",
  state: "Muscat",
  street: "Test",
  building: "1",
  floor: "1",
  apartment: "2",
};
it.runIf(
  process.env.GENERATION_INTEGRATION_TEST === "true" &&
    process.env.APP_ENV !== "production",
)(
  "serializes simultaneous purchases, recovers early events and grants once under contention",
  async () => {
    const marker = randomUUID();
    const owner = await db.user.create({
      data: { name: "Fixture", email: marker + "@example.org" },
    });
    const org = await db.organization.create({
      data: { name: "Test", slug: marker, ownerUserId: owner.id },
    });
    const input = {
      organizationId: org.id,
      userId: owner.id,
      billing,
      packageId: "5" as const,
      idempotencyKey: randomUUID(),
    };
    const orderId = randomInt(10000000, 999999999999);
    const event: VerifiedPaymobTransaction = {
      orderId: String(orderId),
      transactionId: String(orderId + 1),
      signature: marker,
      outcome: "PAID",
      amountBaisa: 5000n,
      currency: "OMR",
      integrationId: "11",
    };
    const request = vi.fn(async (_url: string, options: RequestInit) => {
      const { special_reference } = JSON.parse(String(options.body));
      return Response.json({
        id: "pi_" + marker,
        intention_order_id: orderId,
        special_reference,
        client_secret: "fixture",
      });
    });
    vi.stubGlobal("fetch", request);
    vi.stubEnv("PAYMOB_LIVE_AUDIENCE", "pilot");
    vi.stubEnv("PAYMOB_LIVE_PILOT_ORGANIZATIONS", org.id);
    vi.stubEnv("PAYMOB_LIVE_CAPABILITIES", "card");
    try {
      expect(
        (await startOnlinePayment(config, { ...input, userId: "unrelated" }))
          .kind,
      ).toBe("forbidden");
      expect(
        (await startOnlinePayment({ ...config, checkoutPaused: true }, input))
          .kind,
      ).toBe("paused");
      expect(
        (await startOnlinePayment(config, { ...input, packageId: "10" })).kind,
      ).toBe("paused");
      expect(
        (
          await startOnlinePayment(config, {
            ...input,
            organizationId: "outsider",
          })
        ).kind,
      ).toBe("paused");
      expect(request).not.toHaveBeenCalled();
      const results = await Promise.all(
        [input, { ...input, idempotencyKey: randomUUID() }].map((x) =>
          startOnlinePayment(config, x),
        ),
      );
      expect(results.map((x) => x.kind).sort()).toEqual([
        "checkout",
        "existing",
      ]);
      expect(request).toHaveBeenCalledTimes(1);
      vi.stubEnv("PAYMOB_LIVE_AUDIENCE", "off");
      const outcomes = await Promise.all(
        Array.from({ length: 5 }, () => receivePaymobEvent(config, event)),
      );
      expect(outcomes.filter((v) => v === "settled")).toHaveLength(1);
      const wallet = await db.wallet.findUniqueOrThrow({
        where: { organizationId: org.id },
        include: { entries: true },
      });
      expect(wallet.balanceCache).toBe(5000n);
      expect(wallet.entries).toHaveLength(1);
      expect(wallet.entries[0]?.referenceType).toBe("ONLINE_PAYMENT");
      vi.stubEnv("PAYMOB_LIVE_AUDIENCE", "pilot");
      const early = {
        ...event,
        signature: marker + "early",
        orderId: String(orderId + 2),
        transactionId: String(orderId + 3),
      };
      expect(await receivePaymobEvent(config, early)).toBe("unmatched");
      expect(
        await db.paymobInbox.count({ where: { fingerprint: early.signature } }),
      ).toBe(1);
      request.mockImplementationOnce(async (_url, options) =>
        Response.json({
          id: "pi_second_" + marker,
          intention_order_id: orderId + 2,
          special_reference: JSON.parse(String(options.body)).special_reference,
          client_secret: "fixture",
        }),
      );
      const recovered = await startOnlinePayment(config, {
        ...input,
        idempotencyKey: randomUUID(),
      });
      expect(recovered).toMatchObject({ kind: "existing", status: "PAID" });
      expect(
        await db.paymobInbox.count({ where: { fingerprint: early.signature } }),
      ).toBe(0);
      expect(
        (await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } }))
          .balanceCache,
      ).toBe(10000n);
      request.mockRejectedValueOnce(new Error("timeout"));
      expect(
        await startOnlinePayment(config, {
          ...input,
          idempotencyKey: randomUUID(),
        }),
      ).toMatchObject({ kind: "unknown" });
      expect(
        await startOnlinePayment(config, {
          ...input,
          idempotencyKey: randomUUID(),
        }),
      ).toMatchObject({ kind: "existing", status: "UNKNOWN" });
      expect(request).toHaveBeenCalledTimes(3);

      // Turning off checkout must not hide the owner's history or an unresolved payment.
      vi.stubEnv("PAYMOB_ENABLED", "false");
      const reference = wallet.entries[0]!.referenceId!;
      const history = await customerBilling(org.id, owner.id, reference, 1);
      expect(history.rows).toHaveLength(3);
      expect(history.selected).toMatchObject({
        id: reference,
        status: "PAID",
        credits: "5000",
      });
      expect(history.active?.status).toBe("UNKNOWN");
      expect(history.options).toBeNull();
      expect(await customerBilling(org.id, "unrelated", reference, 1)).toEqual({
        active: null,
        selected: null,
        rows: [],
        more: false,
        options: null,
      });
      // A delayed delivery can recover even an expired test checkout once.
      const sandbox = { ...config, mode: "test" as const };
      const testOrder = orderId + 4;
      const testTransaction = orderId + 5;
      const testPayment = await db.onlinePayment.create({
        data: {
          organizationId: org.id,
          createdById: owner.id,
          idempotencyKey: randomUUID(),
          mode: "test",
          status: "EXPIRED",
          amountBaisa: 5000n,
          integrationIds: ["11"],
          providerOrderId: String(testOrder),
          expiresAt: new Date(Date.now() - 60000),
        },
      });
      const obj = {
        amount_cents: 5000,
        created_at: "2026-12-08T00:00:00Z",
        currency: "OMR",
        error_occured: false,
        has_parent_transaction: false,
        id: testTransaction,
        integration_id: 11,
        is_3d_secure: true,
        is_auth: false,
        is_capture: false,
        is_refunded: false,
        is_standalone_payment: true,
        is_voided: false,
        order: { id: testOrder },
        owner: 789,
        pending: false,
        source_data: { pan: "2346", sub_type: "MasterCard", type: "card" },
        success: true,
      };
      const signature = createHmac("sha512", sandbox.hmacSecret)
        .update(
          `50002026-12-08T00:00:00ZOMRfalsefalse${testTransaction}11truefalsefalsefalsetruefalse${testOrder}789false2346MasterCardcardtrue`,
        )
        .digest("hex");
      const verified = verifyPaymobTransaction(
        { type: "TRANSACTION", obj },
        signature,
        sandbox.hmacSecret,
      );
      expect(verified).not.toBeNull();
      expect(await receivePaymobEvent(sandbox, verified!)).toBe("settled");
      expect(await receivePaymobEvent(sandbox, verified!)).toBe("duplicate");
      expect(
        await db.onlinePayment.findUniqueOrThrow({
          where: { id: testPayment.id },
        }),
      ).toMatchObject({
        status: "TEST_PAID",
        creditsGranted: 0n,
        ledgerEntryId: null,
      });
      expect(
        await db.onlinePaymentEvent.count({
          where: { paymentId: testPayment.id },
        }),
      ).toBe(1);
      expect(
        (await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } }))
          .balanceCache,
      ).toBe(10000n);

      await db.organization.update({
        where: { id: org.id },
        data: { status: "SUSPENDED" },
      });
      expect(
        await customerBilling(org.id, owner.id, reference, 1),
      ).toMatchObject({
        active: null,
        selected: null,
        rows: [],
      });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      const organizationId = org.id;
      await db.$transaction([
        db.paymobInbox.deleteMany({
          where: { fingerprint: { startsWith: marker } },
        }),
        db.onlinePaymentEvent.deleteMany({
          where: { payment: { organizationId } },
        }),
        db.onlinePayment.deleteMany({ where: { organizationId } }),
        db.ledgerEntry.deleteMany({ where: { wallet: { organizationId } } }),
        db.wallet.deleteMany({ where: { organizationId } }),
        db.auditEvent.deleteMany({ where: { organizationId } }),
        db.organization.delete({ where: { id: organizationId } }),
        db.user.delete({ where: { id: owner.id } }),
      ]);
    }
  },
  20000,
);
