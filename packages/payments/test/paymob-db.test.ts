import { randomUUID, randomInt } from "node:crypto";
import { db } from "@aiwa/db";
import { it, expect, vi } from "vitest";
import { receivePaymobEvent, startOnlinePayment } from "../src/online-payments";
import type { PaymobConfig, VerifiedPaymobTransaction } from "../src/paymob";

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
    try {
      expect(
        (await startOnlinePayment(config, { ...input, userId: "unrelated" }))
          .kind,
      ).toBe("forbidden");
      expect(
        (await startOnlinePayment({ ...config, checkoutPaused: true }, input))
          .kind,
      ).toBe("paused");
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
    } finally {
      vi.unstubAllGlobals();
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
