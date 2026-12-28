import type { Prisma } from "@aiwa/db";

// A hold is a real debit of spendable balance. Its release and the final
// reversal commit together, so no other spender can see the intermediate sum.
export async function lockGrant(
  tx: Prisma.TransactionClient,
  payment: {
    id: string;
    organizationId: string;
    ledgerEntryId: string | null;
    creditsGranted: bigint;
  },
) {
  await tx.$queryRaw`SELECT id FROM Wallet WHERE organizationId=${payment.organizationId} FOR UPDATE`;
  const wallet = await tx.wallet.findUniqueOrThrow({
    where: { organizationId: payment.organizationId },
  });
  const grant =
    payment.ledgerEntryId &&
    (await tx.ledgerEntry.findUnique({ where: { id: payment.ledgerEntryId } }));
  if (
    !grant ||
    grant.walletId !== wallet.id ||
    grant.referenceType !== "ONLINE_PAYMENT" ||
    grant.referenceId !== payment.id ||
    grant.type !== "PAYMENT_GRANT" ||
    grant.amountCredits !== payment.creditsGranted ||
    grant.amountCredits <= 0n
  )
    throw Error("Invalid payment grant");
  const [linked, recorded, grants] = await Promise.all([
    tx.ledgerEntry.aggregate({
      where: { reversalOfId: grant.id },
      _sum: { amountCredits: true },
    }),
    tx.paymentCaseEvent.aggregate({
      where: {
        creditDelta: { gt: 0n },
        case: { charge: { paymentId: payment.id } },
      },
      _sum: { creditDelta: true },
    }),
    tx.ledgerEntry.count({
      where: {
        referenceType: "ONLINE_PAYMENT",
        referenceId: payment.id,
        type: "PAYMENT_GRANT",
      },
    }),
  ]);
  if (
    grants !== 1 ||
    (linked._sum.amountCredits ?? 0n) !== (recorded._sum.creditDelta ?? 0n)
  )
    throw Error("Reconcile the grant before moving credits");
  return { wallet, grant };
}
export async function movePaymentCredits(
  tx: Prisma.TransactionClient,
  payment: Parameters<typeof lockGrant>[1],
  caseId: string,
  key: string,
  action: "HOLD" | "RELEASE" | "REVERSE" | "RESTORE",
  amount: bigint,
) {
  if (amount <= 0n) throw Error("Invalid movement");
  const { wallet, grant } = await lockGrant(tx, payment);
  const debit = action === "HOLD" || action === "REVERSE";
  const balanceAfter = wallet.balanceCache + (debit ? -amount : amount);
  if (balanceAfter < 0n) throw Error("Insufficient spendable balance");
  const type =
    action === "HOLD"
      ? "RESERVATION"
      : action === "REVERSE"
        ? "REVERSAL"
        : "RELEASE";
  const referenceType =
    action === "REVERSE" ? "ONLINE_PAYMENT" : "PAYMENT_CASE";
  const entry = await tx.ledgerEntry.create({
    data: {
      type,
      walletId: wallet.id,
      amountCredits: amount,
      balanceAfter,
      referenceType,
      referenceId: action === "REVERSE" ? payment.id : caseId,
      reversalOfId: action === "REVERSE" ? grant.id : null,
      idempotencyKey: "pay6:" + key + ":" + action,
      metadata: { caseId, action },
      description: {
        HOLD: "Payment review hold",
        RELEASE: "Payment hold released",
        REVERSE: "Purchased credits reversed",
        RESTORE: "Dispute recovery credited",
      }[action],
    },
  });
  await tx.wallet.update({
    where: { id: wallet.id },
    data: { balanceCache: balanceAfter, version: { increment: 1 } },
  });
  return entry.id;
}
