import { db, Prisma } from "@aiwa/db";
import { grantCredits } from "@aiwa/credits";
import {
  createPaymobIntention,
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
      const payment = await tx.onlinePayment.create({
        data: {
          organizationId: input.organizationId,
          createdById: input.userId,
          idempotencyKey: input.idempotencyKey,
          mode: config.mode,
          amountBaisa,
          integrationIds: config.integrationIds.map(String),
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
      paymentId: result.paymentId,
      amountBaisa,
      billing: input.billing,
    });
    await db.onlinePayment.update({
      where: { id: result.paymentId },
      data: {
        providerOrderId: intention.orderId,
        providerIntentionId: intention.intentionId,
        status: "PENDING",
      },
    });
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
  return db.$transaction(
    async (tx) => {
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
      const needsReview =
        !matches || event.outcome === "REVIEW" || differentPaidTransaction;
      await tx.onlinePaymentEvent.create({
        data: {
          paymentId: payment.id,
          signature: event.signature,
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
      if (event.outcome !== "PAID") return "recorded";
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
      return "settled";
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}
