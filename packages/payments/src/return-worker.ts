import { randomUUID } from "node:crypto";
import { db } from "@aiwa/db";
import { enqueueMail } from "@aiwa/mail";
import {
  advance,
  authorizedFinance,
  complete,
  eligible,
  lockOrder,
  providerReturned,
  release,
  txOptions,
  type Case,
} from "./payment-cases";
import {
  canSubmit,
  inspectCharge,
  inspectChild,
  returnConfig,
  submitReturn,
  type Charge,
  type ChargeSnapshot,
} from "./return-gateway";

const minute = 60000;
const system = (action: string) => ({
  key: randomUUID(),
  fingerprint: "worker",
  actorId: null,
  action,
});

export async function remind() {
  const due = await db.paymentCase.findMany({
    where: {
      kind: "DISPUTE",
      openChargeId: { not: null },
      state: { in: ["REQUESTED", "REOPENED", "EVIDENCE_REQUIRED"] },
      deadline: { lte: new Date(Date.now() + 48 * 60 * minute) },
      OR: [
        { reminderAt: null },
        { reminderAt: { lt: new Date(Date.now() - 24 * 60 * minute) } },
      ],
    },
    orderBy: { deadline: "asc" },
    take: 20,
  });
  for (const row of due)
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM PaymentCase WHERE id=${row.id} FOR UPDATE`;
      const user = await authorizedFinance(tx, row.assigneeId);
      if (!row.deadline) return;
      // A disabled assignee must not starve the next batch of reminders.
      const recipient =
        user ??
        (await tx.user.findFirst({
          where: {
            disabledAt: null,
            emailVerified: true,
            twoFactorEnabled: true,
            platformRole: "PLATFORM_OWNER",
          },
          select: { id: true, email: true },
          orderBy: { id: "asc" },
        }));
      if (!recipient) return;
      const now = new Date();
      const updated = await tx.paymentCase.updateMany({
        where: { id: row.id, version: row.version, reminderAt: row.reminderAt },
        data: { reminderAt: now },
      });
      if (!updated.count) return;
      const text =
        "A payment dispute " +
        (row.deadline <= now ? "is overdue." : "is due within 48 hours.") +
        " Open Payments → Cases in Aiwa Creators to review the provider deadline.";
      await enqueueMail(
        {
          kind: "SECURITY",
          userId: recipient.id,
          to: recipient.email,
          subject: "Payment evidence deadline",
          template: "finance.deadline.v1",
          text,
          html: "<p>" + text + "</p>",
          idempotencyKey:
            "dispute:" +
            row.id +
            ":" +
            row.version +
            ":" +
            now.toISOString().slice(0, 10),
        },
        tx,
      );
    }, txOptions);
}

async function recordSubmission(
  c: Charge,
  row: Case,
  result: Awaited<ReturnType<typeof submitReturn>> | null,
) {
  await db.$transaction(async (tx) => {
    await lockOrder(tx, c.paymentId);
    const current = await tx.paymentCase.findUniqueOrThrow({
      where: { id: row.id },
    });
    if (current.state !== "SUBMITTING" || current.version !== row.version)
      return;
    const state = !result
      ? "UNKNOWN"
      : result.pending
        ? "PENDING"
        : result.success
          ? "VERIFYING"
          : "DECLINED";
    await advance(tx, c, current, system(state), {
      providerActionId: result?.id,
      state,
      nextCheck: new Date(),
    });
  }, txOptions);
}

// One irreversible transition to SUBMITTING precedes the network write. A
// crash on either side of the call can only lead to another GET, never a POST.
export async function processCharge(id: string) {
  const config = returnConfig();
  if (!config) return;
  const initial = await db.paymentCharge.findUniqueOrThrow({
    where: { id },
    include: { payment: true },
  });
  if (initial.mode !== config.mode) return;
  const now = new Date(),
    lease = new Date(+now + minute);
  const claimed = await db.paymentCharge.updateMany({
    where: { id, OR: [{ checkDue: null }, { checkDue: { lte: now } }] },
    data: { checkDue: lease },
  });
  if (!claimed.count) return;
  const before = await db.paymentCase.findUnique({
    where: { openChargeId: id },
  });
  let snapshot: ChargeSnapshot | null;
  try {
    snapshot = await inspectCharge(config, initial);
  } catch {
    snapshot = null;
  }
  let child: Awaited<ReturnType<typeof inspectChild>> | null = null;
  if (
    snapshot &&
    before?.dispatchedAt &&
    !["VERIFYING", "DECLINED"].includes(before.state)
  ) {
    const callback = await db.onlinePaymentEvent.findMany({
      where: {
        paymentId: initial.paymentId,
        source: "WEBHOOK",
        outcome: "REVIEW",
        transactionId: { not: initial.transactionId },
        createdAt: { gte: before.dispatchedAt },
      },
      distinct: ["transactionId"],
      select: { transactionId: true },
      take: 2,
    });
    const link = await db.paymentCaseEvent.findFirst({
      where: { caseId: before.id, action: "MATCH" },
      orderBy: { createdAt: "desc" },
    });
    const candidate =
      before.providerActionId?.split(":")[1] ??
      link?.evidence ??
      (callback.length === 1 ? callback[0]?.transactionId : null);
    if (candidate)
      try {
        child = await inspectChild(
          config,
          initial,
          candidate,
          before.kind,
          before.amountBaisa,
          before.dispatchedAt,
        );
      } catch {
        /* Keep the hold until the operation and cumulative amount agree. */
      }
  }
  const dispatch = await db.$transaction(async (tx) => {
    const payment = await lockOrder(tx, initial.paymentId);
    const latest = await tx.paymentCharge.findUniqueOrThrow({ where: { id } });
    if (latest.checkDue?.getTime() !== +lease || Date.now() >= +lease) return;
    const row = await tx.paymentCase.findUnique({
      where: { openChargeId: id },
    });
    const same = row?.id === before?.id && row?.version === before?.version;
    const repeat = new Date(Date.now() + 5 * minute);
    if (
      !snapshot ||
      snapshot.refundedBaisa < latest.refundedBaisa ||
      (latest.voided && !snapshot.voided)
    ) {
      await tx.paymentCharge.update({
        where: { id },
        data: {
          checkedAt: new Date(),
          checkDue: repeat,
          checkResult: "UNVERIFIED",
        },
      });
      if (row?.nextCheck)
        await tx.paymentCase.update({
          where: { id: row.id },
          data: { nextCheck: repeat },
        });
      return;
    }
    const recorded = await tx.paymentCharge.update({
      where: { id },
      data: {
        ...snapshot,
        checkResult: "VERIFIED",
        verifiedAt: new Date(),
        checkedAt: new Date(),
        checkDue: null,
      },
    });
    const charge = { ...recorded, payment };
    await tx.auditEvent.create({
      data: {
        targetType: "OnlinePayment",
        targetId: payment.id,
        organizationId: payment.organizationId,
        action: "payment_case.transaction_verified",
        metadata: {
          chargeId: id,
          ownerId: config.owner,
          transactionId: initial.transactionId,
          method: snapshot.method,
          settled: snapshot.settled,
          refunded: snapshot.refundedBaisa.toString(),
          voided: snapshot.voided,
        },
      },
    });
    if (
      !row ||
      !same ||
      !row.nextCheck ||
      (!initial.checkDue && row.nextCheck > now)
    )
      return;
    const returned = providerReturned(charge);
    if (row.state === "APPROVED") {
      if (
        !eligible(charge, row.kind, row.amountBaisa, row.baselineBaisa) ||
        !canSubmit(
          charge.mode,
          charge.method,
          row.kind,
          process.env,
          payment.organizationId,
        ) ||
        !row.approverId ||
        row.approverId === row.requesterId ||
        !(await authorizedFinance(tx, row.approverId)) ||
        !(await authorizedFinance(tx, row.requesterId))
      ) {
        await release(tx, charge, row, "blocked-" + row.id);
        await advance(tx, charge, row, system("BLOCKED"), {
          state: "BLOCKED",
          heldCredits: 0n,
          nextCheck: null,
          openChargeId: null,
        });
        return;
      }
      const submitted = await advance(tx, charge, row, system("SUBMITTING"), {
        state: "SUBMITTING",
        dispatchedAt: new Date(),
        nextCheck: repeat,
      });
      return { charge, row: submitted };
    }
    if (!row.dispatchedAt) return;
    const target = row.baselineBaisa + row.amountBaisa;
    if (child && !child.pending && child.success && !row.providerActionId) {
      const bound = await tx.paymentCase.findUnique({
        where: { providerActionId: child.id },
      });
      if (bound) child = null;
    }
    const linked =
      row.state === "VERIFYING" || (child?.success && !child.pending);
    if (
      linked &&
      returned === target &&
      snapshot.voided === (row.kind === "VOID")
    ) {
      if (child && !row.providerActionId)
        await tx.paymentCase.update({
          where: { id: row.id },
          data: { providerActionId: child.id },
        });
      await complete(tx, charge, row, system("CONFIRMED"));
    } else if (
      (row.state === "DECLINED" ||
        (row.providerActionId && child && !child.pending && !child.success)) &&
      returned === row.baselineBaisa
    ) {
      const op = system("FAILED");
      await release(tx, charge, row, op.key);
      await advance(tx, charge, row, op, {
        state: "FAILED",
        heldCredits: 0n,
        openChargeId: null,
        nextCheck: null,
      });
    } else {
      const nextCheck = new Date(
        Date.now() +
          (Date.now() - +row.dispatchedAt > 60 * minute ? 60 : 5) * minute,
      );
      const state =
        returned !== row.baselineBaisa
          ? "CONFLICT"
          : row.state === "SUBMITTING"
            ? "UNKNOWN"
            : row.state;
      if (row.state === state)
        await tx.paymentCase.update({
          where: { id: row.id },
          data: { nextCheck },
        });
      else await advance(tx, charge, row, system(state), { state, nextCheck });
    }
  }, txOptions);
  if (!dispatch) return;
  let result: Awaited<ReturnType<typeof submitReturn>> | null = null;
  try {
    result = await submitReturn(
      config,
      dispatch.charge,
      dispatch.row.kind,
      dispatch.row.amountBaisa,
    );
  } catch {
    /* Inquiry only from this point. */
  }
  await recordSubmission(dispatch.charge, dispatch.row, result);
}

export async function runPaymentCases(stopping = () => false) {
  await remind();
  const config = returnConfig();
  if (!config || stopping()) return;
  const now = new Date();
  // Inventory older paid reviews by reading the original charge only.
  const reviews = await db.onlinePayment.findMany({
    where: {
      mode: config.mode,
      status: "REVIEW",
      paidAt: { not: null },
      providerTransactionId: { not: null },
      charges: { none: { funded: true } },
    },
    take: 5,
    orderBy: { updatedAt: "asc" },
  });
  if (reviews.length)
    await db.paymentCharge.createMany({
      skipDuplicates: true,
      data: reviews.map((p) => ({
        mode: p.mode,
        transactionId: p.providerTransactionId!,
        paymentId: p.id,
        funded: true,
        amountBaisa: p.amountBaisa,
        checkDue: now,
      })),
    });
  const due = await db.paymentCharge.findMany({
    where: {
      mode: config.mode,
      OR: [
        { checkDue: { lte: now } },
        { checkDue: null, cases: { some: { nextCheck: { lte: now } } } },
      ],
    },
    orderBy: [{ checkDue: "asc" }, { createdAt: "asc" }],
    take: 6,
    select: { id: true },
  });
  let failed = false;
  for (const row of due) {
    if (stopping()) break;
    try {
      await processCharge(row.id);
    } catch {
      failed = true;
    }
  }
  if (failed) throw Error("Payment checks deferred");
}
