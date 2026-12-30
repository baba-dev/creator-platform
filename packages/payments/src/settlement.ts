import type { Prisma } from "@aiwa/db";
import { financeRows } from "./finance";

// A normalized, single-transfer pilot statement. All amounts are integer baisa.
// This is an evidence comparison, never a payment, journal or gateway action.
export type PayoutStatement = {
  merchantId: string;
  transferBaisa: bigint;
  bankBaisa: bigint;
  lines: {
    transactionId: string;
    orderId: string;
    method: "Card" | "OmanNet";
    grossBaisa: bigint;
    refundedBaisa: bigint;
    feeBaisa: bigint;
  }[];
};

export async function compareSettlement(
  tx: Prisma.TransactionClient,
  statement: PayoutStatement,
  merchant: string,
  now = new Date(),
) {
  const { lines, transferBaisa, bankBaisa } = statement;
  const ids = lines.map((l) => l.transactionId);
  if (
    !merchant ||
    merchant !== statement.merchantId ||
    !lines.length ||
    lines.length > 100 ||
    new Set(ids).size !== lines.length ||
    new Set(lines.map((l) => l.orderId)).size !== lines.length
  )
    throw Error("Invalid batch scope");
  const sales = await financeRows(
    { kind: "online", channel: "live", transactions: ids },
    ids.length,
    0,
    tx,
  );
  const charges = await tx.paymentCharge.findMany({
    where: { mode: "live", transactionId: { in: ids } },
    select: {
      paymentId: true,
      transactionId: true,
      amountBaisa: true,
      method: true,
      ownerId: true,
      funded: true,
      verifiedAt: true,
      checkDue: true,
      checkResult: true,
      settled: true,
      voided: true,
      refundedBaisa: true,
      cases: {
        select: {
          kind: true,
          appliedBaisa: true,
          openChargeId: true,
          heldCredits: true,
          shortfall: true,
        },
      },
    },
  });
  const issues: { line: number; code: string }[] = [];
  let net = 0n;
  for (const [i, line] of lines.entries()) {
    const flag = (code: string) => issues.push({ line: i + 1, code });
    const sale = sales.find((s) => s.txn === line.transactionId);
    const charge = charges.find((c) => c.transactionId === line.transactionId);
    net += line.grossBaisa - line.refundedBaisa - line.feeBaisa;
    if (
      line.grossBaisa <= 0n ||
      line.refundedBaisa < 0n ||
      line.refundedBaisa > line.grossBaisa ||
      line.feeBaisa < 0n
    )
      flag("INVALID_AMOUNTS");
    if (
      !sale ||
      sale.state !== "PAID" ||
      sale.currency !== "OMR" ||
      !sale.confirmed ||
      !sale.ledger ||
      sale.issues ||
      sale.orderId !== line.orderId ||
      sale.method !== line.method ||
      sale.amount !== String(line.grossBaisa)
    )
      flag("SALE_OR_LEDGER");
    if (
      !charge ||
      !charge.funded ||
      charge.paymentId !== sale?.id ||
      charge.ownerId !== merchant ||
      charge.amountBaisa !== line.grossBaisa ||
      charge.method !== line.method ||
      charge.settled !== true ||
      charge.voided ||
      charge.checkResult !== "VERIFIED" ||
      charge.checkDue ||
      !charge.verifiedAt ||
      charge.verifiedAt > now ||
      +now - +charge.verifiedAt > 15 * 60_000
    )
      flag("CHARGE_EVIDENCE");
    if (
      charge &&
      (charge.refundedBaisa !== line.refundedBaisa ||
        charge.cases.some(
          (c) =>
            c.openChargeId ||
            c.heldCredits ||
            c.shortfall ||
            (c.kind === "DISPUTE" && c.appliedBaisa),
        ) ||
        charge.cases.reduce((sum, c) => sum + c.appliedBaisa, 0n) !==
          line.refundedBaisa)
    )
      flag("RETURN_OR_DISPUTE");
  }
  const transferMatches = net > 0n && net === transferBaisa;
  const bankMatches = bankBaisa === transferBaisa;
  return {
    matched: !issues.length && transferMatches && bankMatches,
    lines: lines.length,
    transferMatches,
    bankMatches,
    issues,
  };
}
