import { captureBilling, captureEnabled } from "./billing-records";
import { createHash } from "node:crypto";
import { db, Prisma } from "@aiwa/db";
import { lockGrant, movePaymentCredits } from "@aiwa/credits";
import { enqueueMail } from "@aiwa/mail";
import { canSubmit, returnConfig, type Charge } from "./return-gateway";

export class CaseConflict extends Error {}
export function requireCase(
  condition: unknown,
  message = "This case changed. Refresh and review the latest evidence.",
): asserts condition {
  if (!condition) throw new CaseConflict(message);
}
type Tx = Prisma.TransactionClient;
export type Case = Prisma.PaymentCaseGetPayload<object>;
export const caseKinds = ["REFUND", "VOID", "EXTERNAL", "DISPUTE"] as const;
export const reasons = [
  "LEGAL_REQUIREMENT",
  "WRITTEN_AGREEMENT",
  "DUPLICATE",
  "PROVIDER_RECORD",
] as const;
export const actions = [
  "APPROVE",
  "CANCEL",
  "ASSIGN",
  "SUBMIT_EVIDENCE",
  "WON",
  "LOST",
  "WITHDRAWN",
  "REOPEN",
  "WRITE_OFF",
  "CHECK",
  "CLEAR_REVIEW",
  "MATCH",
] as const;
type Scope = {
  paymentId: string;
  transactionId: string;
  actorId: string;
  key: string;
};
type Open = Scope & {
  action: "OPEN";
  kind: (typeof caseKinds)[number];
  basis: (typeof reasons)[number];
  reference: string;
  amount: string;
  deadline?: string;
  fee?: string;
};
type Change = Scope & {
  action: (typeof actions)[number];
  caseId?: string;
  version?: number;
  evidence?: string;
  assignee?: string;
  deadline?: string;
};
export type Operation = Open | Change;
export const txOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  timeout: 15000,
};
export function fingerprint(op: Operation) {
  return createHash("sha256")
    .update(
      JSON.stringify(Object.entries(op).sort(([a], [b]) => a.localeCompare(b))),
    )
    .digest("hex");
}

export async function authorizedFinance(tx: Tx, id: string) {
  return tx.user.findFirst({
    where: {
      id,
      disabledAt: null,
      emailVerified: true,
      twoFactorEnabled: true,
      platformRole: { in: ["FINANCE_ADMIN", "PLATFORM_OWNER"] },
    },
    select: { id: true, email: true },
  });
}
export async function lockOrder(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM OnlinePayment WHERE id=${id} FOR UPDATE`;
  const p = await tx.onlinePayment.findUnique({ where: { id } });
  requireCase(
    p?.paidAt &&
      p.providerOrderId &&
      p.providerTransactionId &&
      p.currency === "OMR" &&
      p.amountBaisa > 0n &&
      ["test", "live"].includes(p.mode),
    "A confirmed OMR payment is required.",
  );
  return p;
}

export function previewAdjustment(
  principal: bigint,
  grant: bigint,
  applied: bigint,
  amount: bigint,
) {
  requireCase(
    principal > 0n &&
      grant >= 0n &&
      applied >= 0n &&
      amount > 0n &&
      amount <= principal - applied,
    "Amount exceeds the remaining principal.",
  );
  return (
    (grant * (applied + amount)) / principal - (grant * applied) / principal
  );
}

export function totals(cases: Case[]) {
  return cases.reduce(
    (t, c) => ({
      applied: t.applied + c.appliedBaisa,
      returned: t.returned + (c.kind === "DISPUTE" ? 0n : c.appliedBaisa),
      held: t.held + c.heldCredits,
      short: t.short + c.shortfall,
    }),
    { applied: 0n, returned: 0n, held: 0n, short: 0n },
  );
}
export function providerReturned(c: Charge) {
  return c.voided ? c.amountBaisa : c.refundedBaisa;
}
export function verified(c: Charge) {
  return (
    !!c.ownerId &&
    !c.checkDue &&
    !!c.verifiedAt &&
    c.checkResult === "VERIFIED" &&
    Date.now() - c.verifiedAt.getTime() < 15 * 60000
  );
}
export function eligible(
  c: Charge,
  kind: string,
  amount: bigint,
  returned: bigint,
) {
  if (!verified(c)) return false;
  if (kind === "EXTERNAL") return providerReturned(c) === returned + amount;
  if (providerReturned(c) !== returned || c.voided) return false;
  if (kind === "VOID")
    return (
      c.method === "Card" &&
      c.settled === false &&
      amount === c.amountBaisa &&
      returned === 0n
    );
  return kind === "REFUND" && c.settled === true;
}

async function notifyOwner(tx: Tx, c: Charge, row: Case, action: string) {
  if (
    c.mode !== "live" ||
    ![
      "APPROVE",
      "CONFIRMED",
      "FAILED",
      "BLOCKED",
      "CANCEL",
      "WON",
      "LOST",
      "WITHDRAWN",
      "REOPEN",
    ].includes(action)
  )
    return;
  const org = await tx.organization.findUniqueOrThrow({
    where: { id: c.payment.organizationId },
    select: { owner: { select: { email: true, id: true } } },
  });
  const text =
    "A payment review has been updated. Open Wallet & billing in Aiwa Creators to see the current status and credit movements. Bank processing times may vary.";
  await enqueueMail(
    {
      organizationId: c.payment.organizationId,
      userId: org.owner.id,
      to: org.owner.email,
      kind: "SECURITY",
      template: "billing.case.v1",
      subject: "Aiwa Creators payment update",
      text,
      html: "<p>" + text + "</p>",
      idempotencyKey: "payment-case:" + row.id + ":" + row.version,
    },
    tx,
  );
}
type Origin = {
  key: string;
  actorId: string | null;
  fingerprint: string;
  action: string;
  evidence?: string;
};
export async function postEvent(
  tx: Tx,
  c: Charge,
  before: Case | null,
  row: Case,
  op: Origin,
) {
  const moneyDelta = row.appliedBaisa - (before?.appliedBaisa ?? 0n);
  const feeDelta =
    (row.appliedBaisa ? row.feeBaisa : 0n) -
    (before?.appliedBaisa ? before.feeBaisa : 0n);
  const event = await tx.paymentCaseEvent.create({
    data: {
      caseId: row.id,
      requestKey: op.key,
      fingerprint: op.fingerprint,
      actorId: op.actorId,
      action: op.action,
      state: row.state,
      evidence: op.evidence,
      moneyDelta,
      feeDelta,
      creditDelta: row.recoveredCredits - (before?.recoveredCredits ?? 0n),
      holdDelta: row.heldCredits - (before?.heldCredits ?? 0n),
    },
  });
  await tx.auditEvent.create({
    data: {
      actorUserId: op.actorId,
      organizationId: c.payment.organizationId,
      targetType: "OnlinePayment",
      targetId: c.paymentId,
      action: "payment_case." + op.action.toLowerCase(),
      requestId: op.key,
      metadata: {
        caseId: row.id,
        state: row.state,
        version: row.version,
        amountBaisa: row.amountBaisa.toString(),
        held: row.heldCredits.toString(),
        recovered: row.recoveredCredits.toString(),
        shortfall: row.shortfall.toString(),
      },
    },
  });
  if (captureEnabled())
    await captureBilling(tx, "online", c.paymentId, { eventId: event.id });
  else await notifyOwner(tx, c, row, op.action);
  return row;
}

export async function advance(
  tx: Tx,
  c: Charge,
  row: Case,
  op: Origin,
  changes: Prisma.PaymentCaseUncheckedUpdateInput,
) {
  const updated = await tx.paymentCase.update({
    where: { id: row.id, version: row.version },
    data: { ...changes, version: { increment: 1 } },
  });
  return postEvent(tx, c, row, updated, op);
}

async function available(tx: Tx, c: Charge, row: Case) {
  if (!row.targetCredits) return 0n;
  requireCase(c.mode === "live" && c.funded);
  const { wallet } = await lockGrant(tx, c.payment);
  return wallet.balanceCache;
}
async function reserve(
  tx: Tx,
  c: Charge,
  row: Case,
  key: string,
  partial = false,
) {
  const balance = await available(tx, c, row);
  requireCase(
    partial || balance >= row.targetCredits,
    "Insufficient available credits. Refer the case to Finance.",
  );
  const amount = balance < row.targetCredits ? balance : row.targetCredits;
  if (amount)
    await movePaymentCredits(tx, c.payment, row.id, key, "HOLD", amount);
  return amount;
}

export async function release(tx: Tx, c: Charge, row: Case, key: string) {
  if (row.heldCredits)
    await movePaymentCredits(
      tx,
      c.payment,
      row.id,
      key,
      "RELEASE",
      row.heldCredits,
    );
}

export async function complete(tx: Tx, c: Charge, row: Case, op: Origin) {
  requireCase(!row.appliedBaisa && row.openChargeId === c.id);
  await release(tx, c, row, op.key);
  const balance = await available(tx, c, row);
  const recoveredCredits =
    row.kind === "EXTERNAL"
      ? row.targetCredits < balance
        ? row.targetCredits
        : balance
      : row.heldCredits;
  if (recoveredCredits)
    await movePaymentCredits(
      tx,
      c.payment,
      row.id,
      op.key,
      "REVERSE",
      recoveredCredits,
    );
  const shortfall = row.targetCredits - recoveredCredits;
  return advance(tx, c, row, op, {
    state: row.kind === "DISPUTE" ? "LOST" : "CONFIRMED",
    openChargeId: shortfall ? c.id : null,
    heldCredits: 0n,
    recoveredCredits,
    shortfall,
    appliedBaisa: row.amountBaisa,
    nextCheck: null,
    approverId: op.actorId ?? row.approverId,
  });
}

function futureDeadline(value: string | undefined) {
  requireCase(
    value && Number.isFinite(Date.parse(value)),
    "Enter the provider deadline.",
  );
  return new Date(value);
}
async function open(tx: Tx, c: Charge, op: Open, origin: Origin, all: Case[]) {
  requireCase(
    !all.some((x) => x.openChargeId),
    "Resolve the open case on this charge first.",
  );
  const { applied, returned } = totals(all);
  const amount = BigInt(op.amount),
    dispute = op.kind === "DISPUTE";
  const grant = c.funded && c.mode === "live" ? c.payment.creditsGranted : 0n;
  if (c.funded && c.mode === "live") await lockGrant(tx, c.payment);
  const targetCredits = previewAdjustment(
    c.amountBaisa,
    grant,
    applied,
    amount,
  );
  requireCase(verified(c), "Verify the charge with Paymob first.");
  if (!dispute)
    requireCase(
      eligible(c, op.kind, amount, returned),
      "Check the latest gateway amount, settlement and method before proceeding.",
    );
  if (dispute)
    requireCase(
      providerReturned(c) === returned,
      "Reconcile any external return before opening a dispute.",
    );
  if (op.kind === "REFUND" || op.kind === "VOID") {
    requireCase(
      c.funded
        ? ["LEGAL_REQUIREMENT", "WRITTEN_AGREEMENT"].includes(op.basis)
        : op.basis === "DUPLICATE",
      "Select an eligible return basis.",
    );
  } else requireCase(op.basis === "PROVIDER_RECORD");
  const row = await tx.paymentCase.create({
    data: {
      chargeId: c.id,
      openChargeId: c.id,
      requesterId: op.actorId,
      assigneeId: op.actorId,
      kind: op.kind,
      state: "REQUESTED",
      basis: op.basis,
      reference: op.reference,
      amountBaisa: amount,
      targetCredits,
      baselineBaisa: returned,
      feeBaisa: dispute ? BigInt(op.fee || "0") : 0n,
      deadline: dispute ? futureDeadline(op.deadline) : null,
      disputeKey: dispute ? c.mode + ":" + op.reference : null,
    },
  });
  return postEvent(tx, c, null, row, origin);
}

async function change(
  tx: Tx,
  c: Charge,
  op: Change,
  origin: Origin,
  all: Case[],
) {
  const row = all.find((x) => x.id === op.caseId);
  requireCase(row && row.version === op.version);
  const active = row.openChargeId === c.id,
    dispute = row.kind === "DISPUTE";
  const patch = (data: Prisma.PaymentCaseUncheckedUpdateInput) =>
    advance(tx, c, row, origin, data);
  switch (op.action) {
    case "MATCH":
      requireCase(
        active &&
          row.dispatchedAt &&
          !row.providerActionId &&
          ["UNKNOWN", "CONFLICT", "SUBMITTING"].includes(row.state) &&
          op.evidence &&
          /^[1-9]\d{0,15}$/.test(op.evidence) &&
          op.evidence !== c.transactionId,
        "Supply the Paymob refund or void transaction ID.",
      );
      return patch({ nextCheck: new Date() });
    case "ASSIGN":
      requireCase(
        active && op.assignee && (await authorizedFinance(tx, op.assignee)),
        "Choose an active finance administrator with MFA.",
      );
      return patch({ assigneeId: op.assignee, reminderAt: null });
    case "APPROVE": {
      requireCase(
        active &&
          row.state === "REQUESTED" &&
          row.requesterId !== op.actorId &&
          op.evidence,
        "Approval requires another authorized administrator.",
      );
      requireCase(
        await authorizedFinance(tx, row.requesterId),
        "The requester is no longer authorized.",
      );
      if (dispute) {
        requireCase(verified(c) && providerReturned(c) === row.baselineBaisa);
        return patch({
          state: "EVIDENCE_REQUIRED",
          approverId: op.actorId,
          heldCredits: await reserve(tx, c, row, op.key, true),
        });
      }
      requireCase(
        eligible(c, row.kind, row.amountBaisa, row.baselineBaisa),
        "Refresh transaction evidence before approval.",
      );
      if (row.kind === "EXTERNAL")
        return complete(tx, c, row, { ...origin, action: "CONFIRMED" });
      requireCase(
        returnConfig()?.mode === c.mode &&
          canSubmit(
            c.mode,
            c.method,
            row.kind,
            process.env,
            c.payment.organizationId,
          ),
        "This gateway action is disabled.",
      );
      return patch({
        state: "APPROVED",
        approverId: op.actorId,
        heldCredits: await reserve(
          tx,
          c,
          row,
          op.key,
          row.basis === "LEGAL_REQUIREMENT",
        ),
        nextCheck: new Date(),
      });
    }
    case "CANCEL":
      requireCase(
        active &&
          ["REQUESTED", "APPROVED"].includes(row.state) &&
          !row.dispatchedAt,
      );
      await release(tx, c, row, op.key);
      return patch({
        state: "CANCELLED",
        openChargeId: null,
        heldCredits: 0n,
        nextCheck: null,
      });
    case "SUBMIT_EVIDENCE":
      requireCase(
        active &&
          dispute &&
          ["EVIDENCE_REQUIRED", "REOPENED"].includes(row.state) &&
          op.evidence,
      );
      return patch({ state: "UNDER_REVIEW" });
    case "WON":
    case "WITHDRAWN":
    case "LOST": {
      requireCase(
        active &&
          dispute &&
          ["EVIDENCE_REQUIRED", "UNDER_REVIEW", "REOPENED"].includes(
            row.state,
          ) &&
          op.evidence &&
          row.requesterId !== op.actorId,
      );
      if (op.action === "LOST") {
        if (row.appliedBaisa)
          return patch({
            state: "LOST",
            openChargeId: row.shortfall ? c.id : null,
          });
        requireCase(
          verified(c) && providerReturned(c) === row.baselineBaisa,
          "Reconcile overlapping returns first.",
        );
        return complete(tx, c, row, origin);
      }
      await release(tx, c, row, op.key);
      if (row.recoveredCredits)
        await movePaymentCredits(
          tx,
          c.payment,
          row.id,
          op.key,
          "RESTORE",
          row.recoveredCredits,
        );
      return patch({
        state: op.action,
        heldCredits: 0n,
        shortfall: 0n,
        writtenOff: 0n,
        recoveredCredits: 0n,
        appliedBaisa: 0n,
        openChargeId: null,
      });
    }
    case "REOPEN": {
      requireCase(
        dispute &&
          ["WON", "WITHDRAWN", "LOST"].includes(row.state) &&
          op.evidence &&
          !all.some((x) => x.id !== row.id && x.openChargeId),
      );
      const { applied, returned } = totals(all.filter((x) => x.id !== row.id));
      requireCase(
        verified(c) &&
          returned === row.baselineBaisa &&
          providerReturned(c) === returned &&
          applied + row.amountBaisa <= c.amountBaisa &&
          row.requesterId !== op.actorId,
      );
      return patch({
        openChargeId: c.id,
        state: "REOPENED",
        deadline: futureDeadline(op.deadline),
        reminderAt: null,
        heldCredits: row.appliedBaisa
          ? 0n
          : await reserve(tx, c, row, op.key, true),
      });
    }
    case "WRITE_OFF":
      requireCase(
        active &&
          row.shortfall > 0n &&
          ["LOST", "CONFIRMED"].includes(row.state) &&
          op.evidence &&
          row.requesterId !== op.actorId,
      );
      return patch({
        shortfall: 0n,
        writtenOff: row.shortfall,
        openChargeId: null,
      });
    default:
      throw new CaseConflict("Unsupported action.");
  }
}

// Serialize all charge and case decisions on the original order before any wallet lock.
export async function managePaymentCase(op: Operation) {
  return db.$transaction(async (tx) => {
    const p = await lockOrder(tx, op.paymentId);
    requireCase(
      await authorizedFinance(tx, op.actorId),
      "Finance authorization required.",
    );
    const digest = fingerprint(op);
    const existing = await tx.paymentCaseEvent.findUnique({
      where: { requestKey: op.key },
    });
    if (existing) {
      requireCase(existing.fingerprint === digest);
      return existing.caseId;
    }
    const auditId = "charge-check-" + op.key;
    const previous = await tx.auditEvent.findUnique({ where: { id: auditId } });
    if (previous) {
      requireCase((previous.metadata as { digest: string })?.digest === digest);
      return null;
    }
    const funded = p.providerTransactionId === op.transactionId;
    if (!funded) {
      const event = await tx.onlinePaymentEvent.findFirst({
        where: {
          paymentId: p.id,
          transactionId: op.transactionId,
          OR: [{ reportedOutcome: "PAID" }, { outcome: "PAID" }],
        },
      });
      requireCase(
        event &&
          !(await tx.onlinePayment.findUnique({
            where: { providerTransactionId: op.transactionId },
          })),
        "This transaction cannot be assigned to this payment.",
      );
    }
    const where = {
      mode_transactionId: { mode: p.mode, transactionId: op.transactionId },
    };
    const charge = await tx.paymentCharge.upsert({
      where,
      create: {
        mode: p.mode,
        transactionId: op.transactionId,
        paymentId: p.id,
        funded,
        amountBaisa: p.amountBaisa,
      },
      update: {},
      include: { payment: true },
    });
    requireCase(charge.paymentId === p.id && charge.funded === funded);
    const all = await tx.paymentCase.findMany({
      where: { chargeId: charge.id },
    });
    if (op.action === "CHECK" || op.action === "CLEAR_REVIEW") {
      if (op.action === "CHECK") {
        requireCase(
          returnConfig()?.mode === p.mode,
          "Enable inquiry for the matching mode.",
        );
        await tx.paymentCharge.update({
          where: { id: charge.id },
          data: { checkDue: new Date() },
        });
      } else {
        requireCase(
          op.evidence && funded && p.status === "REVIEW" && verified(charge),
        );
        const charges = await tx.paymentCharge.findMany({
          where: { paymentId: p.id },
          include: { cases: true },
        });
        const successes = await tx.onlinePaymentEvent.findMany({
          where: {
            paymentId: p.id,
            OR: [{ reportedOutcome: "PAID" }, { outcome: "PAID" }],
          },
          select: { transactionId: true },
        });
        requireCase(
          (p.mode === "test" || !!(await lockGrant(tx, p))) &&
            successes.every((e) =>
              charges.some((t) => t.transactionId === e.transactionId),
            ) &&
            charges.every(
              (t) =>
                verified({ ...t, payment: p }) &&
                t.ownerId === charge.ownerId &&
                t.verifiedAt &&
                t.verifiedAt >= p.updatedAt &&
                !t.cases.some((x) => x.openChargeId) &&
                providerReturned({ ...t, payment: p }) ===
                  totals(t.cases).returned &&
                (t.funded || totals(t.cases).returned === t.amountBaisa),
            ),
          "Verify all charges and reconcile outstanding discrepancies before clearing review.",
        );
        await tx.onlinePayment.update({
          where: { id: p.id },
          data: {
            status: p.mode === "live" ? "PAID" : "TEST_PAID",
            lastInquiryResult: "VERIFIED",
          },
        });
      }
      await tx.auditEvent.create({
        data: {
          id: auditId,
          actorUserId: op.actorId,
          organizationId: p.organizationId,
          targetType: "OnlinePayment",
          targetId: p.id,
          requestId: op.key,
          action: "payment_case." + op.action.toLowerCase(),
          metadata: { digest, evidence: op.evidence ?? null },
        },
      });
      return null;
    }
    const origin = {
      actorId: op.actorId,
      key: op.key,
      fingerprint: digest,
      action: op.action,
      evidence: op.action === "OPEN" ? op.reference : op.evidence,
    };
    return (
      await (op.action === "OPEN"
        ? open(tx, charge, op, origin, all)
        : change(tx, charge, op, origin, all))
    ).id;
  }, txOptions);
}

// A manual reversal only reverses credits. Record separate proof that the
// full payment was returned outside the platform, without moving funds.
export async function recordManualRepayment(op: {
  paymentId: string;
  actorId: string;
  key: string;
  reference: string;
}) {
  await db.$transaction(async (tx) => {
    requireCase(
      await authorizedFinance(tx, op.actorId),
      "Finance authorization required.",
    );
    await tx.$queryRaw`SELECT id FROM ManualPayment WHERE id=${op.paymentId} FOR UPDATE`;
    const p = await tx.manualPayment.findUnique({
      where: { id: op.paymentId },
    });
    requireCase(
      p?.status === "REVERSED" &&
        p.reversedAt &&
        p.confirmedAt &&
        p.ledgerEntryId &&
        p.creditsGranted &&
        p.amountBaisa > 0n,
      "A reversed manual payment is required.",
    );
    const grant = await tx.ledgerEntry.findFirst({
      where: {
        id: p.ledgerEntryId,
        wallet: { organizationId: p.organizationId },
        referenceId: p.id,
        referenceType: "MANUAL_PAYMENT",
        type: "PAYMENT_GRANT",
        amountCredits: p.creditsGranted,
      },
    });
    const reversals = await tx.ledgerEntry.findMany({
      where: { reversalOfId: p.ledgerEntryId },
      take: 2,
    });
    const [r] = reversals;
    requireCase(
      grant &&
        r &&
        reversals.length === 1 &&
        r.walletId === grant.walletId &&
        r.type === "REVERSAL" &&
        r.referenceType === "MANUAL_PAYMENT" &&
        r.referenceId === p.id &&
        r.amountCredits === p.creditsGranted,
      "Reconcile the wallet ledger first.",
    );
    const id = "manual-repayment-" + p.id;
    const previous = await tx.auditEvent.findUnique({ where: { id } });
    if (previous) {
      requireCase(
        (previous.metadata as { reference?: string })?.reference ===
          op.reference,
        "Repayment has already been recorded.",
      );
      return;
    }
    await tx.auditEvent.create({
      data: {
        id,
        actorUserId: op.actorId,
        organizationId: p.organizationId,
        action: "payment.repayment_recorded",
        targetId: p.id,
        targetType: "ManualPayment",
        requestId: op.key,
        metadata: {
          reference: op.reference,
          amountBaisa: p.amountBaisa.toString(),
        },
      },
    });
    if (captureEnabled()) await captureBilling(tx, "manual", p.id, "repaid");
  }, txOptions);
}
