import { db, type Prisma } from "@aiwa/db";
import { totals } from "./payment-cases";
import { canSubmit } from "./return-gateway";

export async function chargeDesk(paymentId: string) {
  const payment = await db.onlinePayment.findUnique({
    where: { id: paymentId },
    include: {
      organization: { select: { wallet: { select: { balanceCache: true } } } },
      events: {
        where: { OR: [{ reportedOutcome: "PAID" }, { outcome: "PAID" }] },
        distinct: ["transactionId"],
        select: { transactionId: true },
        take: 50,
      },
      charges: {
        include: {
          cases: {
            orderBy: { createdAt: "desc" },
            include: { events: { orderBy: { createdAt: "desc" }, take: 25 } },
          },
        },
      },
    },
  });
  if (!payment?.paidAt || !payment.providerTransactionId) return [];
  const primary = payment.providerTransactionId;
  return [
    ...new Set([primary, ...payment.events.map((e) => e.transactionId)]),
  ].map((transactionId) => {
    const c = payment.charges.find((x) => x.transactionId === transactionId);
    const cases = c?.cases ?? [],
      t = totals(cases);
    const funded = primary === transactionId;
    return {
      paymentId,
      transactionId,
      funded,
      mode: payment.mode,
      method: c?.method,
      principal: String(payment.amountBaisa),
      applied: String(t.applied),
      returned: String(t.returned),
      grant: funded ? String(payment.creditsGranted) : "0",
      balance: String(payment.organization.wallet?.balanceCache ?? 0n),
      checked: c?.verifiedAt?.toISOString(),
      result: c?.checkResult,
      queued: !!c?.checkDue,
      voided: c?.voided,
      settled: c?.settled,
      external: String(
        c?.voided ? payment.amountBaisa : (c?.refundedBaisa ?? 0n),
      ),
      review: payment.status === "REVIEW",
      refundEnabled: canSubmit(
        payment.mode,
        c?.method ?? null,
        "REFUND",
        process.env,
        payment.organizationId,
      ),
      voidEnabled: canSubmit(
        payment.mode,
        c?.method ?? null,
        "VOID",
        process.env,
        payment.organizationId,
      ),
      cases: cases.map((row) => ({
        id: row.id,
        version: row.version,
        kind: row.kind,
        state: row.state,
        basis: row.basis,
        active: !!row.openChargeId,
        amount: String(row.amountBaisa),
        target: String(row.targetCredits),
        held: String(row.heldCredits),
        recovered: String(row.recoveredCredits),
        shortfall: String(row.shortfall),
        writtenOff: String(row.writtenOff),
        fee: String(row.feeBaisa),
        requester: row.requesterId,
        assignee: row.assigneeId,
        approver: row.approverId,
        deadline: row.deadline?.toISOString(),
        reference: row.reference,
        providerActionId: row.providerActionId,
        events: row.events.map((e) => ({
          action: e.action,
          actor: e.actorId,
          date: e.createdAt.toISOString(),
          evidence: e.evidence,
        })),
      })),
    };
  });
}

export type DeskCharge = Awaited<ReturnType<typeof chargeDesk>>[number];
export function caseFilter(view: string): Prisma.PaymentCaseWhereInput {
  switch (view) {
    case "history":
      return {};
    case "approval":
      return { state: "REQUESTED" };
    case "uncertain":
      return {
        state: {
          in: [
            "UNKNOWN",
            "CONFLICT",
            "SUBMITTING",
            "VERIFYING",
            "PENDING",
            "DECLINED",
          ],
        },
      };
    case "shortfall":
      return { shortfall: { gt: 0n } };
    case "evidence":
      return {
        kind: "DISPUTE",
        state: { in: ["EVIDENCE_REQUIRED", "REQUESTED", "REOPENED"] },
      };
    default:
      return { openChargeId: { not: null } };
  }
}
export function adjustmentEvents(
  from?: Date,
  until?: Date,
  mode?: "live" | "test",
) {
  return db.paymentCaseEvent.findMany({
    where: { createdAt: { gte: from, lt: until }, case: { charge: { mode } } },
    select: {
      id: true,
      createdAt: true,
      action: true,
      state: true,
      moneyDelta: true,
      creditDelta: true,
      holdDelta: true,
      feeDelta: true,
      case: {
        select: {
          id: true,
          kind: true,
          amountBaisa: true,
          shortfall: true,
          providerActionId: true,
          heldCredits: true,
          writtenOff: true,
          appliedBaisa: true,
          openChargeId: true,
          charge: {
            select: {
              transactionId: true,
              mode: true,
              method: true,
              funded: true,
              voided: true,
              paymentId: true,
              amountBaisa: true,
              payment: {
                select: {
                  paidAt: true,
                  organization: { select: { name: true } },
                },
              },
            },
          },
        },
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 10001,
  });
}
