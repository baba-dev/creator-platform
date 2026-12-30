import { db, type Prisma } from "@aiwa/db";
import { billingAudience } from "@aiwa/mail";

type Tx = Prisma.TransactionClient;
export type BillingRecord = Prisma.BillingRecordGetPayload<object>;
type Channel = "online" | "manual";
type Event = Prisma.PaymentCaseEventGetPayload<{
  include: { case: { include: { charge: true } } };
}>;
type Fact = Pick<
  BillingRecord,
  "sourceKey" | "kind" | "amountBaisa" | "creditChange" | "effectiveAt"
> &
  Partial<
    Pick<
      BillingRecord,
      "holdChange" | "originalId" | "funded" | "caseId" | "method"
    >
  >;
export const captureEnabled = () =>
  process.env.BILLING_RECORDS_ENABLED === "true";
export const downloadsEnabled = () =>
  process.env.BILLING_DOWNLOADS_ENABLED === "true";
export const renderEnabled = () =>
  process.env.BILLING_RENDER_ENABLED === "true";

export class BillingConflict extends Error {}
const requireProof = (ok: unknown) => {
  if (!ok)
    throw new BillingConflict(
      "Verify the payment and grant before issuing documents.",
    );
};

function caseFact(event: Event, originalId: string): Fact | null {
  const c = event.case;
  const kind =
    event.moneyDelta < 0n
      ? "RECOVERY"
      : event.moneyDelta > 0n
        ? c.kind === "DISPUTE"
          ? "LOSS"
          : c.kind === "VOID" || (c.kind === "EXTERNAL" && c.charge.voided)
            ? "VOID"
            : "REFUND"
        : event.action === "APPROVE"
          ? c.kind === "DISPUTE"
            ? "DISPUTE"
            : "APPROVED"
          : [
                "WON",
                "WITHDRAWN",
                "REOPEN",
                "FAILED",
                "BLOCKED",
                "CANCEL",
              ].includes(event.action)
            ? event.action === "FAILED"
              ? "DECLINED"
              : event.action
            : null;
  if (!kind) return null;
  return {
    sourceKey: "case:" + event.id,
    originalId,
    kind,
    caseId: c.id,
    amountBaisa: c.amountBaisa,
    creditChange: -event.creditDelta,
    holdChange: event.holdDelta,
    funded: c.charge.funded,
    method: c.charge.method ?? "Paymob",
    effectiveAt: event.createdAt,
  };
}

// Called under the source payment lock. No rendering, SMTP or network I/O here.
export async function captureBilling(
  tx: Tx,
  channel: Channel,
  paymentId: string,
  source:
    | "settled"
    | "reversed"
    | "repaid"
    | "status"
    | "history"
    | { eventId: string },
) {
  if (!captureEnabled()) return;
  const historic = source === "history";
  const scope = {
    where: { id: paymentId },
    include: {
      organization: {
        select: {
          id: true,
          name: true,
          ownerUserId: true,
          owner: { select: { email: true } },
        },
      },
    },
  };
  const online =
    channel === "online"
      ? await tx.onlinePayment.findUniqueOrThrow(scope)
      : null;
  if (online && online.mode !== "live") return;
  const manual =
    channel === "manual"
      ? await tx.manualPayment.findUniqueOrThrow(scope)
      : null;
  const p = online ?? manual!;
  const org = p.organization;
  const effectiveAt = online?.paidAt ?? manual?.confirmedAt;
  async function issue(f: Fact, document: boolean, historical = historic) {
    const existing = await tx.billingRecord.findUnique({
      where: { sourceKey: f.sourceKey },
    });
    if (existing) {
      if (
        existing.organizationId !== org.id ||
        existing.paymentId !== paymentId ||
        existing.channel !== channel ||
        existing.kind !== f.kind ||
        existing.amountBaisa !== f.amountBaisa ||
        existing.creditChange !== f.creditChange ||
        existing.originalId !== (f.originalId ?? null)
      )
        throw new BillingConflict(
          "The recorded financial facts differ. Investigate the source.",
        );
      return existing;
    }
    const send = !historical && billingAudience(org.owner.email);
    const row = await tx.billingRecord.create({
      data: {
        organizationId: org.id,
        workspace: org.name,
        channel,
        paymentId,
        method: p.method ?? "Paymob",
        historical,
        ...f,
        ...(document ? { render: { create: {} } } : {}),
        ...(send
          ? {
              deliveries: {
                create: {
                  requestKey: "auto:" + f.sourceKey,
                  ownerId: org.ownerUserId,
                  dueAt: new Date(
                    Date.now() +
                      (f.kind === "PROCESSING"
                        ? 900000
                        : f.kind === "FAILED"
                          ? 60000
                          : 0),
                  ),
                },
              },
            }
          : {}),
      },
    });
    return row;
  }
  if (source === "status") {
    if (manual?.status === "REJECTED" && manual.rejectedAt)
      await issue(
        {
          kind: "REJECTED",
          sourceKey: "rejected:" + p.id,
          amountBaisa: p.amountBaisa,
          creditChange: 0n,
          effectiveAt: manual.rejectedAt,
        },
        false,
      );
    if (
      online &&
      !online.paidAt &&
      ["FAILED", "PROCESSING"].includes(online.status)
    )
      await issue(
        {
          kind: online.status,
          sourceKey: online.status + ":" + p.id,
          amountBaisa: p.amountBaisa,
          creditChange: 0n,
          effectiveAt: online.updatedAt,
        },
        false,
      );
    return;
  }
  if (
    !effectiveAt ||
    !p.ledgerEntryId ||
    !p.creditsGranted ||
    p.creditsGranted <= 0n ||
    p.amountBaisa <= 0n ||
    !org.name.trim()
  )
    throw new BillingConflict("Missing payment proof.");
  requireProof(
    online
      ? online.currency === "OMR" &&
          !!online.providerTransactionId &&
          ["PAID", "REVIEW"].includes(online.status)
      : ["CONFIRMED", "REVERSED"].includes(p.status),
  );
  const link = {
    referenceId: p.id,
    referenceType: online ? "ONLINE_PAYMENT" : "MANUAL_PAYMENT",
    type: "PAYMENT_GRANT" as const,
  };
  const grants = await tx.ledgerEntry.findMany({
    where: link,
    select: {
      id: true,
      amountCredits: true,
      wallet: { select: { organizationId: true } },
    },
    take: 2,
  });
  const grant = grants[0];
  requireProof(
    grants.length === 1 &&
      grant?.id === p.ledgerEntryId &&
      grant.amountCredits === p.creditsGranted &&
      grant.wallet.organizationId === org.id,
  );
  const original = await issue(
    {
      sourceKey: channel + ":" + p.id,
      kind: "PURCHASE",
      amountBaisa: p.amountBaisa,
      creditChange: p.creditsGranted,
      effectiveAt,
    },
    true,
    source !== "settled",
  );
  if (manual?.status === "REVERSED") {
    if (!manual.reversedAt) throw new BillingConflict("Missing reversal date.");
    const reverse = await tx.ledgerEntry.findMany({
      where: { reversalOfId: p.ledgerEntryId },
      take: 2,
    });
    const r = reverse[0];
    requireProof(
      reverse.length === 1 &&
        r?.type === "REVERSAL" &&
        r.referenceId === paymentId &&
        r.referenceType === "MANUAL_PAYMENT" &&
        r.amountCredits === p.creditsGranted,
    );
    await issue(
      {
        sourceKey: "reversed:" + p.id,
        originalId: original.id,
        kind: "REVERSED",
        amountBaisa: p.amountBaisa,
        creditChange: -p.creditsGranted,
        effectiveAt: manual.reversedAt,
      },
      true,
      source !== "reversed",
    );
    const proof = await tx.auditEvent.findUnique({
      where: { id: "manual-repayment-" + p.id },
    });
    if (
      proof?.action === "payment.repayment_recorded" &&
      proof.organizationId === org.id &&
      proof.targetId === p.id
    )
      await issue(
        {
          sourceKey: "repaid:" + p.id,
          originalId: original.id,
          kind: "REPAID",
          amountBaisa: p.amountBaisa,
          creditChange: 0n,
          effectiveAt: proof.createdAt,
        },
        true,
        source !== "repaid",
      );
  }
  if (online && (historic || typeof source === "object")) {
    const events = await tx.paymentCaseEvent.findMany({
      where: {
        id: typeof source === "object" ? source.eventId : undefined,
        case: { charge: { paymentId, mode: "live" } },
        ...(historic ? { moneyDelta: { not: 0n } } : {}),
      },
      include: { case: { include: { charge: true } } },
      take: 101,
    });
    if (events.length > 100)
      throw new BillingConflict("Large history requires manual review.");
    for (const e of events) {
      const f = caseFact(e, original.id);
      if (f) await issue(f, e.moneyDelta !== 0n);
    }
  }
}

export async function ownerRecords(
  organizationId: string,
  userId: string,
  page: number,
) {
  if (!downloadsEnabled()) return [];
  const owner = await db.organization.findFirst({
    where: { id: organizationId, ownerUserId: userId, status: "ACTIVE" },
    select: { id: true },
  });
  if (!owner) return [];
  const docs = await db.billingRecord.findMany({
    where: { organizationId, render: { isNot: null } },
    orderBy: [{ effectiveAt: "desc" }, { id: "desc" }],
    take: 11,
    skip: 10 * (page - 1),
    select: {
      id: true,
      channel: true,
      paymentId: true,
      issuedAt: true,
      kind: true,
      method: true,
      workspace: true,
      creditChange: true,
      amountBaisa: true,
      effectiveAt: true,
      historical: true,
      originalId: true,
      funded: true,
      render: { select: { status: true } },
    },
  });
  // The statement is current. Original PDFs always retain their issued values.
  const ids = docs
    .filter((r) => r.channel === "online")
    .map((r) => r.paymentId);
  const charges = ids.length
    ? await db.paymentCharge.findMany({
        where: {
          paymentId: { in: ids },
          payment: { organizationId },
          mode: "live",
          funded: true,
        },
        select: { paymentId: true, cases: { select: { appliedBaisa: true } } },
      })
    : [];
  const returned = new Map<string, bigint>();
  for (const c of charges)
    returned.set(
      c.paymentId,
      c.cases.reduce(
        (sum, item) => sum + item.appliedBaisa,
        returned.get(c.paymentId) ?? 0n,
      ),
    );
  return docs.map(({ channel, paymentId, ...r }) => ({
    ...r,
    remaining:
      channel === "online" && r.kind === "PURCHASE"
        ? r.amountBaisa - (returned.get(paymentId) ?? 0n)
        : null,
  }));
}
