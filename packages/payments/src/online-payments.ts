import { checkoutOffer } from "./activation";
import { captureBilling, captureEnabled } from "./billing-records";
import { db, Prisma } from "@aiwa/db";
import { grantCredits } from "@aiwa/credits";
import {
  createPaymobIntention,
  checkoutSeconds,
  type PaymobBilling,
  type PaymobConfig,
  type VerifiedPaymobTransaction,
} from "./paymob";

export const rechargePackages = {
  "5": 5_000n,
  "10": 10_000n,
  "25": 25_000n,
  "50": 50_000n,
} as const;
export type RechargePackage = keyof typeof rechargePackages;

export async function startOnlinePayment(
  config: PaymobConfig,
  input: {
    organizationId: string;
    userId: string;
    packageId: RechargePackage;
    idempotencyKey: string;
    billing: PaymobBilling;
  },
) {
  const offer = checkoutOffer(config, input.organizationId);
  if (!offer || (offer.pilot && input.packageId !== "5"))
    return { kind: "paused" } as const;
  config = offer.config;
  const amountBaisa = rechargePackages[input.packageId];
  const result = await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM Organization WHERE id = ${input.organizationId} FOR UPDATE`;
      const organization = await tx.organization.findUnique({
        where: { id: input.organizationId },
      });
      if (
        !organization ||
        organization.status !== "ACTIVE" ||
        organization.ownerUserId !== input.userId
      )
        return { kind: "forbidden" } as const;
      const prior = await tx.onlinePayment.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId: input.organizationId,
            idempotencyKey: input.idempotencyKey,
          },
        },
      });
      if (prior) {
        if (
          prior.amountBaisa !== amountBaisa ||
          prior.mode !== config.mode ||
          prior.createdById !== input.userId
        )
          return { kind: "conflict" } as const;
        // Never automatically repeat an ambiguous provider submission.
        return {
          kind: "existing",
          paymentId: prior.id,
          status: prior.status,
        } as const;
      }
      // Serialize even independent browser tabs with different idempotency keys.
      // Only untouched checkouts may time out. A pending bank result never expires here.
      const scope = { organizationId: input.organizationId, mode: config.mode };
      await tx.onlinePayment.updateMany({
        where: { ...scope, status: "PENDING", expiresAt: { lte: new Date() } },
        data: { status: "EXPIRED" },
      });
      const active = await tx.onlinePayment.findFirst({
        where: {
          ...scope,
          status: {
            in: ["CREATING", "UNKNOWN", "PENDING", "PROCESSING", "REVIEW"],
          },
        },
        select: { id: true, status: true },
      });
      if (active)
        return {
          kind: "existing",
          paymentId: active.id,
          status: active.status,
        } as const;
      const payment = await tx.onlinePayment.create({
        data: {
          organizationId: input.organizationId,
          createdById: input.userId,
          idempotencyKey: input.idempotencyKey,
          mode: config.mode,
          amountBaisa,
          integrationIds: config.integrationIds.map(String),
          omanNetId: config.omanNetId,
        },
      });
      await tx.auditEvent.create({
        data: {
          actorUserId: input.userId,
          organizationId: input.organizationId,
          action: "online_payment.created",
          targetType: "OnlinePayment",
          targetId: payment.id,
          metadata: { mode: config.mode, amountBaisa: amountBaisa.toString() },
        },
      });
      return { kind: "created", paymentId: payment.id } as const;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
  if (result.kind !== "created") return result;
  try {
    const intention = await createPaymobIntention(config, {
      organizationId: input.organizationId,
      paymentId: result.paymentId,
      amountBaisa,
      billing: input.billing,
    });
    const linked = await db.onlinePayment.updateMany({
      where: { id: result.paymentId, status: "CREATING" },
      data: {
        providerOrderId: intention.orderId,
        providerIntentionId: intention.intentionId,
        status: "PENDING",
        // Start after receiving the response, with a grace period for delivery.
        expiresAt: new Date(Date.now() + (checkoutSeconds + 120) * 1000),
      },
    });
    if (!linked.count)
      return { kind: "unknown", paymentId: result.paymentId } as const;
    // A callback may arrive while the intention response is still in flight.
    const early = await db.paymobInbox.findMany({
      where: { orderId: intention.orderId, mode: config.mode },
      orderBy: { createdAt: "asc" },
      take: 32,
    });
    for (const row of early) {
      if (!isOutcome(row.outcome)) continue;
      await processInboxEvent(config, {
        ...row,
        signature: row.fingerprint,
        outcome: row.outcome,
      });
    }
    if (early.length) {
      const current = await db.onlinePayment.findUniqueOrThrow({
        where: { id: result.paymentId },
      });
      return {
        kind: "existing",
        paymentId: current.id,
        status: current.status,
      } as const;
    }
    return {
      kind: "checkout",
      paymentId: result.paymentId,
      checkoutUrl: intention.checkoutUrl,
    } as const;
  } catch {
    await db.onlinePayment.updateMany({
      where: { id: result.paymentId, status: "CREATING" },
      data: { status: "UNKNOWN" },
    });
    return { kind: "unknown", paymentId: result.paymentId } as const;
  }
}

export async function settleOnlinePayment(
  config: PaymobConfig,
  event: VerifiedPaymobTransaction,
) {
  return db.$transaction((tx) => settleInTransaction(tx, config, event), {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  });
}

export async function settleInTransaction(
  tx: Prisma.TransactionClient,
  config: PaymobConfig,
  event: VerifiedPaymobTransaction,
  source: "WEBHOOK" | "INQUIRY" = "WEBHOOK",
) {
  // Lock the payment before reading state or granting credits.
  await tx.$queryRaw`SELECT id FROM OnlinePayment WHERE providerOrderId = ${event.orderId} FOR UPDATE`;
  const payment = await tx.onlinePayment.findUnique({
    where: { providerOrderId: event.orderId },
  });
  if (!payment || payment.mode !== config.mode) return "unmatched";
  if (
    await tx.onlinePaymentEvent.findUnique({
      where: { signature: event.signature },
    })
  )
    return "duplicate";
  const matches =
    event.currency === payment.currency &&
    event.amountBaisa === payment.amountBaisa &&
    Array.isArray(payment.integrationIds) &&
    payment.integrationIds.includes(event.integrationId);
  const alreadyPaid = payment.paidAt !== null;
  const differentPaidTransaction =
    alreadyPaid &&
    event.outcome === "PAID" &&
    payment.providerTransactionId !== event.transactionId;
  const reused =
    event.outcome === "PAID" &&
    (await tx.onlinePayment.findFirst({
      where: {
        providerTransactionId: event.transactionId,
        id: { not: payment.id },
      },
      select: { id: true },
    }));
  const inconsistent =
    !alreadyPaid &&
    event.outcome === "PAID" &&
    (payment.creditsGranted !== 0n ||
      payment.ledgerEntryId ||
      (await tx.ledgerEntry.findFirst({
        where: {
          OR: [
            {
              referenceType: "ONLINE_PAYMENT",
              referenceId: payment.id,
              type: "PAYMENT_GRANT",
            },
            { idempotencyKey: "paymob:grant:" + payment.id },
          ],
        },
        select: { id: true },
      })));
  const needsReview =
    !!reused ||
    !!inconsistent ||
    !matches ||
    event.outcome === "REVIEW" ||
    differentPaidTransaction;
  await tx.onlinePaymentEvent.create({
    data: {
      paymentId: payment.id,
      signature: event.signature,
      source,
      reportedOutcome: event.outcome,
      transactionId: event.transactionId,
      outcome: needsReview ? "REVIEW" : event.outcome,
    },
  });
  if (needsReview) {
    await tx.onlinePayment.update({
      where: { id: payment.id },
      data: { status: "REVIEW" },
    });
    await tx.auditEvent.create({
      data: {
        organizationId: payment.organizationId,
        action: "online_payment.review_required",
        targetType: "OnlinePayment",
        targetId: payment.id,
      },
    });
    return "review";
  }
  if (alreadyPaid || payment.status === "REVIEW") return "recorded";
  const method = payment.omanNetId === event.integrationId ? "OmanNet" : "Card";
  if (event.outcome !== "PAID") {
    // A decline on another attempt cannot clear an outstanding bank confirmation.
    const conflictingPending =
      event.outcome === "FAILED" &&
      payment.status === "PROCESSING" &&
      (await tx.onlinePaymentEvent.findFirst({
        where: {
          paymentId: payment.id,
          outcome: "PENDING",
          transactionId: { not: event.transactionId },
        },
      }));
    if (!conflictingPending)
      await tx.onlinePayment.update({
        where: { id: payment.id },
        data: {
          status: event.outcome === "PENDING" ? "PROCESSING" : "FAILED",
          method,
        },
      });
    if (!conflictingPending && captureEnabled())
      await captureBilling(tx, "online", payment.id, "status");
    return "recorded";
  }
  let ledgerEntryId: string | null = null;
  let creditsGranted = 0n;
  // Test-mode transactions never affect a spendable wallet.
  if (config.mode === "live") {
    const wallet = await tx.wallet.upsert({
      where: { organizationId: payment.organizationId },
      create: { organizationId: payment.organizationId },
      update: {},
    });
    const entry = await grantCredits(tx, {
      walletId: wallet.id,
      type: "PAYMENT_GRANT",
      amountCredits: payment.amountBaisa,
      idempotencyKey: `paymob:grant:${payment.id}`,
      referenceType: "ONLINE_PAYMENT",
      referenceId: payment.id,
      description: "Online payment credit grant",
    });
    ledgerEntryId = entry.id;
    creditsGranted = payment.amountBaisa;
  }
  await tx.onlinePayment.update({
    where: { id: payment.id },
    data: {
      status: config.mode === "live" ? "PAID" : "TEST_PAID",
      providerTransactionId: event.transactionId,
      method,
      paidAt: new Date(),
      ledgerEntryId,
      creditsGranted,
    },
  });
  await tx.auditEvent.create({
    data: {
      organizationId: payment.organizationId,
      action: "online_payment.confirmed",
      targetType: "OnlinePayment",
      targetId: payment.id,
      metadata: {
        mode: config.mode,
        creditsGranted: creditsGranted.toString(),
      },
    },
  });
  if (captureEnabled())
    await captureBilling(tx, "online", payment.id, "settled");
  return "settled";
}

function isOutcome(
  value: string,
): value is VerifiedPaymobTransaction["outcome"] {
  return ["PAID", "PENDING", "FAILED", "REVIEW"].includes(value);
}

// Persist before attempting correlation so even an interrupted or unmatched callback
// leaves a minimal recovery record. Ledger idempotency also protects a replay after
// a crash between commit and inbox cleanup.
export async function receivePaymobEvent(
  config: PaymobConfig,
  event: VerifiedPaymobTransaction,
) {
  const {
    signature: fingerprint,
    orderId,
    transactionId,
    integrationId,
    currency,
    amountBaisa,
    outcome,
  } = event;
  // One native write avoids Prisma's read-then-create race on concurrent delivery.
  await db.$executeRaw`INSERT INTO PaymobInbox
   (fingerprint,mode,orderId,transactionId,integrationId,currency,amountBaisa,outcome)
   VALUES (${fingerprint},${config.mode},${orderId},${transactionId},${integrationId},${currency},${amountBaisa},${outcome})
   ON DUPLICATE KEY UPDATE fingerprint=VALUES(fingerprint)`;
  return processInboxEvent(config, event);
}

async function processInboxEvent(
  config: PaymobConfig,
  event: VerifiedPaymobTransaction,
) {
  const result = await settleOnlinePayment(config, event);
  // Verified post-payment events prompt a transaction-specific read. The
  // callback itself cannot authorize a reversal or release a wallet hold.
  if (result === "review" || result === "duplicate") {
    await db.paymentCharge.updateMany({
      where: { mode: config.mode, payment: { providerOrderId: event.orderId } },
      data: { checkDue: new Date() },
    });
  }
  if (result !== "unmatched")
    await db.paymobInbox.deleteMany({
      where: { fingerprint: event.signature, mode: config.mode },
    });
  return result;
}

// Only replay normalized, authenticated callbacks for orders that now exist.
export async function recoverInbox(config: PaymobConfig) {
  const rows = await db.$queryRaw<Array<Prisma.PaymobInboxGetPayload<object>>>`
SELECT i.* FROM PaymobInbox i JOIN OnlinePayment p ON p.providerOrderId=i.orderId AND p.mode=i.mode
WHERE i.mode=${config.mode} ORDER BY i.createdAt,i.fingerprint LIMIT 32`;
  for (const row of rows) {
    if (isOutcome(row.outcome))
      await processInboxEvent(config, {
        ...row,
        signature: row.fingerprint,
        outcome: row.outcome,
      });
  }
}
