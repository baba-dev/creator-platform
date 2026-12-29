import { createHash } from "node:crypto";
import { db, Prisma } from "@aiwa/db";
import { billingAudience } from "@aiwa/mail";
import { authorizedFinance, txOptions } from "./payment-cases";
import {
  BillingConflict,
  captureBilling,
  captureEnabled,
  downloadsEnabled,
  renderEnabled,
} from "./billing-records";

type PaymentScope = { channel: "online" | "manual"; paymentId: string };
export type BillingAction = PaymentScope & {
  actorId: string;
  key: string;
  reason: string;
} & ({ action: "BACKFILL" } | { action: "RETRY" | "RESEND"; recordId: string });

export async function downloadReceipt(
  organizationId: string,
  userId: string,
  id: string,
) {
  if (!downloadsEnabled()) return null;
  return db.$transaction(async (tx) => {
    const org = await tx.organization.findFirst({
      where: {
        id: organizationId,
        ownerUserId: userId,
        status: "ACTIVE",
        memberships: { some: { userId } },
      },
      select: { id: true },
    });
    if (!org) return null;
    const doc = await tx.billingRecord.findFirst({
      where: { id, organizationId },
      select: {
        id: true,
        render: { select: { status: true, pdf: true, sha256: true } },
      },
    });
    if (!doc?.render?.pdf || doc.render.status !== "READY") return null;
    if (
      createHash("sha256").update(doc.render.pdf).digest("hex") !==
      doc.render.sha256
    )
      throw new BillingConflict("Document integrity check failed.");
    await tx.auditEvent.create({
      data: {
        actorUserId: userId,
        organizationId,
        targetType: "BillingRecord",
        targetId: id,
        action: "billing.downloaded",
      },
    });
    return doc.render.pdf;
  }, txOptions);
}

export async function billingAction(op: BillingAction) {
  if (!captureEnabled()) throw new BillingConflict("Document capture is off.");
  const valid =
    op.action === "BACKFILL"
      ? op.reason === "HISTORICAL_COPY"
      : op.action === "RETRY"
        ? op.reason === "RENDER_FAILURE"
        : ["OWNER_REQUEST", "DELIVERY_FAILURE"].includes(op.reason);
  if (!valid) throw new BillingConflict("Choose a reason for this action.");
  return db.$transaction(async (tx) => {
    if (!(await authorizedFinance(tx, op.actorId)))
      throw new BillingConflict("Finance authorization required.");
    const { paymentId, channel } = op;
    const manual = channel === "manual";
    if (manual)
      await tx.$queryRaw`SELECT id FROM ManualPayment WHERE id=${paymentId} FOR UPDATE`;
    else
      await tx.$queryRaw`SELECT id FROM OnlinePayment WHERE id=${paymentId} FOR UPDATE`;
    const payment = manual
      ? await tx.manualPayment.findUnique({ where: { id: paymentId } })
      : await tx.onlinePayment.findFirst({
          where: { id: paymentId, mode: "live" },
        });
    if (!payment) throw new BillingConflict("Payment unavailable.");
    const id = "billing-action-" + op.key;
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          op.actorId,
          paymentId,
          channel,
          op.action,
          op.reason,
          op.action === "BACKFILL" ? null : op.recordId,
        ]),
      )
      .digest("hex");
    const previous = await tx.auditEvent.findUnique({ where: { id } });
    if (previous) {
      if ((previous.metadata as { digest?: string })?.digest !== digest)
        throw new BillingConflict("Request already used.");
      return;
    }
    if (op.action === "BACKFILL")
      await captureBilling(tx, channel, paymentId, "history");
    else {
      const record = await tx.billingRecord.findFirst({
        where: {
          id: op.recordId,
          organizationId: payment.organizationId,
          paymentId,
          channel,
          render: { status: op.action === "RETRY" ? "FAILED" : "READY" },
        },
      });
      if (!record) throw new BillingConflict("Document unavailable.");
      if (op.action === "RETRY") {
        if (!renderEnabled()) throw new BillingConflict("Rendering is paused.");
        const result = await tx.billingRender.updateMany({
          where: { recordId: record.id, status: "FAILED", sha256: null },
          data: {
            status: "PENDING",
            claim: null,
            attempts: 0,
            nextAt: new Date(),
          },
        });
        if (!result.count)
          throw new BillingConflict("Only failed documents can be retried.");
      } else {
        const org = await tx.organization.findFirst({
          where: {
            id: record.organizationId,
            status: "ACTIVE",
            owner: { emailVerified: true, disabledAt: null },
          },
          select: { owner: { select: { email: true, id: true } } },
        });
        if (!org || !billingAudience(org.owner.email))
          throw new BillingConflict("Owner delivery is unavailable.");
        const recent = await tx.billingDelivery.findFirst({
          where: {
            recordId: record.id,
            createdAt: { gte: new Date(Date.now() - 60000) },
          },
        });
        if (recent)
          throw new BillingConflict("A delivery was requested recently.");
        const queued = await tx.billingDelivery.findMany({
          where: { recordId: record.id, state: { in: ["PENDING", "QUEUED"] } },
          select: { mailId: true },
        });
        if (
          queued.some((d) => !d.mailId) ||
          (await tx.mailMessage.count({
            where: {
              id: { in: queued.flatMap((d) => (d.mailId ? [d.mailId] : [])) },
              status: { in: ["PENDING", "QUEUED", "SENDING", "RETRY"] },
            },
          }))
        )
          throw new BillingConflict("Delivery already in progress.");
        await tx.billingDelivery.create({
          data: {
            recordId: record.id,
            requestKey: id,
            ownerId: org.owner.id,
            dueAt: new Date(),
          },
        });
      }
    }
    await tx.auditEvent.create({
      data: {
        id,
        actorUserId: op.actorId,
        organizationId: payment.organizationId,
        requestId: op.key,
        action: "billing." + op.action.toLowerCase(),
        targetType: manual ? "ManualPayment" : "OnlinePayment",
        targetId: paymentId,
        metadata: {
          digest,
          reason: op.reason,
          recordId: op.action === "BACKFILL" ? null : op.recordId,
        },
      },
    });
  }, txOptions);
}

export async function billingHistory(scope: PaymentScope) {
  const records = await db.billingRecord.findMany({
    where: scope,
    orderBy: { effectiveAt: "desc" },
    include: {
      render: { select: { status: true, attempts: true } },
      deliveries: { orderBy: { createdAt: "desc" }, take: 3 },
    },
    take: 40,
  });
  const ids = records.flatMap((r) =>
    r.deliveries.flatMap((d) => (d.mailId ? [d.mailId] : [])),
  );
  const mail = await db.mailMessage.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      status: true,
      attemptCount: true,
      recipient: true,
      lastErrorCode: true,
    },
  });
  return records.map((r) => ({
    id: r.id,
    kind: r.kind,
    amount: r.amountBaisa,
    credits: r.creditChange,
    effectiveAt: r.effectiveAt,
    issuedAt: r.issuedAt,
    historical: r.historical,
    original: r.originalId,
    render: r.render,
    deliveries: r.deliveries.map((d) => {
      const m = mail.find((x) => x.id === d.mailId);
      return {
        id: d.id,
        state: m?.status === "SENT" ? "SMTP accepted" : (m?.status ?? d.state),
        attempts: m?.attemptCount ?? 0,
        recipient: m
          ? m.recipient.charAt(0) + "•••@" + m.recipient.split("@").pop()
          : "Workspace owner",
        error:
          m?.lastErrorCode === "DELIVERY_UNCERTAIN"
            ? "Delivery uncertain. Check the mail log before resending."
            : m?.lastErrorCode
              ? "Transport failed"
              : null,
      };
    }),
  }));
}

export const billingViews = [
  "missing",
  "render",
  "delivery",
  "stale",
  "recent",
] as const;
type WorkItem = PaymentScope & {
  workspace: string;
  organizationId: string;
  reason: string;
  effective: Date;
};
export async function billingQueue(
  view: (typeof billingViews)[number],
  page = 1,
) {
  // Compare against authoritative grants and adjustment events, never the current net balance.
  const missing = Prisma.sql`
 SELECT 'online' channel,p.id paymentId,p.organizationId,p.paidAt effective,'Purchase' reason FROM OnlinePayment p
 WHERE p.mode='live' AND p.paidAt IS NOT NULL AND NOT EXISTS(SELECT 1 FROM BillingRecord b WHERE b.sourceKey=CONCAT('online:',p.id))
 UNION ALL SELECT 'manual',m.id,m.organizationId,m.confirmedAt,'Manual receipt' FROM ManualPayment m
 WHERE m.confirmedAt IS NOT NULL AND NOT EXISTS(SELECT 1 FROM BillingRecord b WHERE b.sourceKey=CONCAT('manual:',m.id))
 UNION ALL SELECT 'manual',m.id,m.organizationId,COALESCE(m.reversedAt,m.confirmedAt,m.createdAt),'Credit reversal' FROM ManualPayment m
 WHERE m.status='REVERSED' AND NOT EXISTS(SELECT 1 FROM BillingRecord b WHERE b.sourceKey=CONCAT('reversed:',m.id))
 UNION ALL SELECT 'manual',m.id,m.organizationId,a.createdAt,'Repayment' FROM ManualPayment m JOIN AuditEvent a ON a.id=CONCAT('manual-repayment-',m.id)
 WHERE NOT EXISTS(SELECT 1 FROM BillingRecord b WHERE b.sourceKey=CONCAT('repaid:',m.id))
 UNION ALL SELECT 'online',p.id,p.organizationId,e.createdAt,'Adjustment' FROM PaymentCaseEvent e JOIN PaymentCase c ON c.id=e.caseId JOIN PaymentCharge ch ON ch.id=c.chargeId JOIN OnlinePayment p ON p.id=ch.paymentId
 WHERE p.mode='live' AND e.moneyDelta<>0 AND NOT EXISTS(SELECT 1 FROM BillingRecord b WHERE b.sourceKey=CONCAT('case:',e.id))`;
  const now = new Date(Date.now() - 1800000);
  const filter =
    view === "render"
      ? Prisma.sql`r.status='FAILED'`
      : view === "delivery"
        ? Prisma.sql`(m.status IN ('FAILED','SUPPRESSED') OR d.state='SUPPRESSED')`
        : view === "stale"
          ? Prisma.sql`((d.state='PENDING' AND d.dueAt<${now}) OR (m.status IN ('PENDING','QUEUED','RETRY','SENDING') AND m.createdAt<${now}) OR (r.status IN ('PENDING','RENDERING') AND r.nextAt<${now}))`
          : Prisma.sql`1=1`;
  const rows =
    view === "missing"
      ? missing
      : Prisma.sql`SELECT b.channel,b.paymentId,b.organizationId,b.effectiveAt effective,b.kind reason FROM BillingRecord b LEFT JOIN BillingRender r ON r.recordId=b.id LEFT JOIN BillingDelivery d ON d.recordId=b.id LEFT JOIN MailMessage m ON m.id=d.mailId WHERE ${filter}`;
  return db.$queryRaw<
    WorkItem[]
  >`SELECT DISTINCT q.*,o.name workspace FROM (${rows}) q JOIN Organization o ON o.id=q.organizationId ORDER BY effective DESC,paymentId,reason LIMIT 21 OFFSET ${(page - 1) * 20}`;
}
