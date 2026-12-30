import { db, type Prisma } from "@aiwa/db";
import {
  enqueueMail,
  normalizeRecipient,
  escapeHtml,
  emailShell,
  type MailDraft,
} from "./index";

type Tx = Prisma.TransactionClient;
type Delivery = Prisma.BillingDeliveryGetPayload<{ include: { record: true } }>;
const content: Record<string, [string, string]> = {
  PURCHASE: [
    "Payment received",
    "Credits were added to your workspace. Open Wallet & billing for your purchase receipt.",
  ],
  PROCESSING: [
    "Payment confirmation delayed",
    "We’re still checking this payment. Please avoid paying again while we confirm the result.",
  ],
  FAILED: [
    "Payment unsuccessful",
    "No credits were added for this attempt. Check Wallet & billing before starting another payment.",
  ],
  REJECTED: [
    "Payment declined",
    "This manual payment was declined. Contact support if you need help.",
  ],
  DISPUTE: [
    "Payment under review",
    "Your workspace may have credits on hold during the review.",
  ],
  APPROVED: [
    "Return approved",
    "The return is awaiting confirmation. Held credits are temporarily unavailable.",
  ],
  DECLINED: [
    "Return declined",
    "The return was declined. Any credits held for it have been released.",
  ],
  CANCEL: [
    "Review cancelled",
    "This request was closed before submission. Any hold has been released.",
  ],
  BLOCKED: [
    "Return stopped",
    "The return was stopped before submission. Any hold has been released.",
  ],
  REFUND: [
    "Refund confirmed",
    "Paymob confirmed the refund. Your bank may need additional time to show it.",
  ],
  VOID: [
    "Card payment voided",
    "Paymob confirmed the void. Your bank may need time to remove the authorization.",
  ],
  LOSS: [
    "Chargeback confirmed",
    "The dispute has been resolved in the payer’s favor. Review the credit adjustment in your wallet.",
  ],
  WON: [
    "Payment review resolved",
    "The dispute was resolved in the merchant’s favor. The review hold has ended.",
  ],
  WITHDRAWN: [
    "Dispute withdrawn",
    "The review has closed and the hold has ended.",
  ],
  REOPEN: [
    "Payment review reopened",
    "We will update you when we have the outcome.",
  ],
  RECOVERY: [
    "Chargeback reversed",
    "The prior loss was reversed. Any credits previously recovered have been restored.",
  ],
  REVERSED: [
    "Wallet credits reversed",
    "This adjustment records a credit reversal only. Repayment is confirmed separately.",
  ],
  REPAID: [
    "Repayment recorded",
    "Finance has recorded a repayment outside Paymob.",
  ],
};
export function billingAudience(to: string) {
  const mode = process.env.BILLING_EMAIL_MODE;
  return (
    mode === "live" ||
    (mode === "allowlist" &&
      !!to &&
      (process.env.BILLING_EMAIL_ALLOWLIST ?? "")
        .split(",")
        .map(normalizeRecipient)
        .includes(normalizeRecipient(to)))
  );
}
export function billingEmail(
  d: Delivery,
  to: string,
  slug: string,
  appUrl: string,
): MailDraft {
  const r = d.record;
  const [title, copy] = content[r.kind] ?? [
    "Payment update",
    "Review the current payment status in Wallet & billing.",
  ];
  const duplicate = !d.requestKey.startsWith("auto:");
  const subject = duplicate ? "Copy · " + title : title;
  const amount =
    r.amountBaisa / 1000n +
    "." +
    (r.amountBaisa % 1000n).toString().padStart(3, "0") +
    " OMR";
  const url = new URL("/app/" + encodeURIComponent(slug) + "/billing", appUrl)
    .href;
  const lines = [
    ...(duplicate
      ? [
          "Copy of the record dated " +
            r.effectiveAt.toLocaleDateString("en-GB", {
              timeZone: "Asia/Muscat",
            }) +
            ". No new payment was made.",
        ]
      : []),
    ...(r.historical ? ["Reconstructed from confirmed payment history."] : []),
    r.workspace,
    amount + " · " + r.method,
    ...(!r.funded ? ["Additional charge · no wallet grant"] : []),
    ...(r.creditChange
      ? [r.creditChange.toLocaleString("en-US") + " credits"]
      : []),
    ...(r.holdChange
      ? [r.holdChange.toLocaleString("en-US") + " credits on hold (change)"]
      : []),
    "Reference " + r.id,
  ];
  return {
    kind: "ROUTINE",
    sensitive: true,
    template: "billing.v2." + r.kind,
    to,
    subject,
    organizationId: r.organizationId,
    userId: d.ownerId,
    idempotencyKey: "billing-delivery:" + d.id,
    text: [subject, copy, ...lines, "Open Wallet & billing", url].join("\n\n"),
    html: emailShell(
      subject,
      '<p style="line-height:1.6">' +
        escapeHtml(copy) +
        '</p><div style="padding:18px;border-radius:12px;background:#f6f4ee;line-height:1.75;overflow-wrap:anywhere">' +
        lines.map(escapeHtml).join("<br>") +
        '</div><p><a style="display:inline-block;padding:13px 18px;background:#6c35df;color:white;border-radius:10px;text-decoration:none" href="' +
        escapeHtml(url) +
        '">Open Wallet &amp; billing</a></p>',
    ),
  };
}

async function recipient(tx: Tx, d: Delivery) {
  const r = d.record;
  const org = await tx.organization.findFirst({
    where: {
      id: r.organizationId,
      status: "ACTIVE",
      ownerUserId: d.ownerId,
      owner: { disabledAt: null, emailVerified: true },
    },
    select: { slug: true, owner: { select: { email: true } } },
  });
  if (!org || !billingAudience(org.owner.email)) return null;
  if (["PROCESSING", "FAILED"].includes(r.kind)) {
    const p = await tx.onlinePayment.findFirst({
      where: {
        id: r.paymentId,
        mode: "live",
        organizationId: r.organizationId,
        paidAt: null,
        status: r.kind === "FAILED" ? "FAILED" : "PROCESSING",
      },
    });
    if (!p) return null;
  }
  if (r.caseId && ["APPROVED", "DISPUTE", "REOPEN"].includes(r.kind)) {
    const c = await tx.paymentCase.findFirst({
      where: {
        id: r.caseId,
        openChargeId: { not: null },
        charge: { paymentId: r.paymentId, mode: "live" },
      },
    });
    if (!c || ["LOST", "CONFIRMED"].includes(c.state)) return null;
  }
  return org;
}
export const billingPaused = () =>
  !["allowlist", "live"].includes(process.env.BILLING_EMAIL_MODE ?? "");
export async function dispatchBillingMail(appUrl: string) {
  if (billingPaused()) return;
  const pending = await db.billingDelivery.findMany({
    where: { state: "PENDING", dueAt: { lte: new Date() } },
    select: { id: true },
    orderBy: { dueAt: "asc" },
    take: 20,
  });
  for (const { id } of pending) {
    await db.$transaction(
      async (tx) => {
        const claimed = await tx.billingDelivery.updateMany({
          where: { id, state: "PENDING" },
          data: { state: "QUEUED" },
        });
        if (!claimed.count) return;
        const d = await tx.billingDelivery.findUniqueOrThrow({
          where: { id },
          include: { record: true },
        });
        const org = await recipient(tx, d);
        const mail = org
          ? await enqueueMail(
              billingEmail(d, org.owner.email, org.slug, appUrl),
              tx,
            )
          : null;
        await tx.billingDelivery.update({
          where: { id },
          data: mail ? { mailId: mail.id } : { state: "SUPPRESSED" },
        });
        await tx.auditEvent.create({
          data: {
            organizationId: d.record.organizationId,
            targetType: "BillingRecord",
            targetId: d.recordId,
            action: mail ? "billing.queued" : "billing.suppressed",
            requestId: id,
          },
        });
      },
      { isolationLevel: "ReadCommitted" },
    );
  }
}

export async function currentBillingRecipient(id: string, to: string) {
  const d = await db.billingDelivery.findUnique({
    where: { mailId: id },
    include: { record: true },
  });
  const org = d && (await recipient(db, d));
  return !!org && normalizeRecipient(org.owner.email) === to;
}
export async function deliveryAudit(tx: Tx, id: string, status: string) {
  const delivery = await tx.billingDelivery.findUniqueOrThrow({
    where: { mailId: id },
    include: { record: true },
  });
  await tx.auditEvent.create({
    data: {
      organizationId: delivery.record.organizationId,
      targetType: "BillingRecord",
      targetId: delivery.recordId,
      action: "billing." + status,
      requestId: delivery.id,
    },
  });
}
