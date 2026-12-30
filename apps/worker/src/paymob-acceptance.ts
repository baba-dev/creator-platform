import { z } from "zod";
import { gatewayDiagnostics, returnAvailability } from "@aiwa/payments";
import type { Prisma } from "@aiwa/db";

const id = z.string().regex(/^[1-9]\d{0,18}$/);
const baisa = z
  .string()
  .regex(/^(0|[1-9]\d{0,18})$/)
  .transform((v) => BigInt(v));
export const statementSchema = z.strictObject({
  mode: z.literal("live"),
  currency: z.literal("OMR"),
  merchantId: id,
  transferBaisa: baisa,
  bankBaisa: baisa,
  lines: z
    .array(
      z.strictObject({
        transactionId: id,
        orderId: id,
        method: z.enum(["Card", "OmanNet"]),
        grossBaisa: baisa,
        refundedBaisa: baisa,
        feeBaisa: baisa,
      }),
    )
    .min(1)
    .max(100),
});

export async function acceptanceReport(
  tx: Prisma.TransactionClient,
  env: NodeJS.ProcessEnv,
) {
  const config = gatewayDiagnostics(env);
  const mode = config.mode;
  const returns = (method: string, kind: string) =>
    mode && config.inquiry === "Enabled"
      ? returnAvailability(mode, method, kind, env)
      : "Disabled";
  const evidence = [];
  for (const scope of ["test", "live"]) {
    for (const method of ["Card", "OmanNet"]) {
      const paid = {
        mode: scope,
        method,
        status: scope === "live" ? ("PAID" as const) : ("TEST_PAID" as const),
        paidAt: { not: null },
      };
      const payments = await tx.onlinePayment.count({ where: paid });
      const callback = await tx.onlinePayment.count({
        where: {
          ...paid,
          events: { some: { source: "WEBHOOK", outcome: "PAID" } },
        },
      });
      const recovered = await tx.onlinePayment.count({
        where: {
          ...paid,
          events: { some: { source: "INQUIRY", outcome: "PAID" } },
        },
      });
      const settled = await tx.paymentCharge.count({
        where: {
          mode: scope,
          method,
          checkResult: "VERIFIED",
          settled: true,
          voided: false,
          checkDue: null,
        },
      });
      const returned = await tx.paymentCharge.count({
        where: {
          mode: scope,
          method,
          checkResult: "VERIFIED",
          refundedBaisa: { gt: 0n },
        },
      });
      evidence.push({
        mode: scope,
        method,
        payments,
        callback,
        recovered,
        settled,
        returned,
      });
    }
  }
  const unmatched = await tx.paymobInbox.count();
  const unresolved = await tx.onlinePayment.count({
    where: {
      status: {
        in: ["CREATING", "PENDING", "PROCESSING", "UNKNOWN", "REVIEW"],
      },
    },
  });
  const testGrantAnomalies = await tx.onlinePayment.count({
    where: {
      mode: "test",
      OR: [{ ledgerEntryId: { not: null } }, { creditsGranted: { not: 0n } }],
    },
  });
  const openCases = await tx.paymentCase.count({
    where: { openChargeId: { not: null } },
  });
  return {
    config,
    cardRefund: returns("Card", "REFUND"),
    cardVoid: returns("Card", "VOID"),
    omanNetRefund: returns("OmanNet", "REFUND"),
    evidence,
    unmatched,
    unresolved,
    testGrantAnomalies,
    openCases,
  };
}
