import { db, Prisma } from "@aiwa/db";

export type FinanceFilter = {
  method?: string;
  q?: string;
  channel?: string;
  status?: string;
  from?: Date;
  until?: Date;
  exceptions?: boolean;
  id?: string;
  transactions?: string[];
  kind?: string;
};
export type FinanceRow = {
  kind: "online" | "manual" | "inbox";
  id: string;
  orgId: string | null;
  workspace: string;
  channel: string;
  method: string;
  opened: Date;
  confirmed: Date | null;
  state: string;
  amount: string;
  currency: string;
  credits: string;
  ledger: string | null;
  orderId: string | null;
  txn: string | null;
  reference: string | null;
  cheque: string | null;
  issues: string;
  lastCheck: string | null;
  realPayment: bigint | number;
};
type Summary = {
  total: bigint;
  exceptions: string;
  gross: string;
  online: string;
  manual: string;
  credits: string;
  settled: string;
  testCount: string;
};

// Keep report, queue and export on the same definition. String casts preserve
// full bigints and DECIMAL sums across the Prisma raw SQL boundary.
function report(f: FinanceFilter) {
  const conditions: Prisma.Sql[] = [Prisma.sql`1=1`];
  if (f.q)
    conditions.push(
      Prisma.sql`(LOCATE(${f.q},CONCAT_WS(' ',r.id,o.name,o.slug,u.email,r.orderId,r.txn,r.reference,r.cheque))>0 OR EXISTS(SELECT 1 FROM OnlinePaymentEvent e WHERE r.kind='online' AND e.paymentId=r.id AND e.transactionId=${f.q}))`,
    );
  if (f.method) conditions.push(Prisma.sql`r.method=${f.method}`);
  if (f.channel) conditions.push(Prisma.sql`r.channel=${f.channel}`);
  if (f.status) conditions.push(Prisma.sql`r.state=${f.status}`);
  if (f.from) conditions.push(Prisma.sql`r.opened>=${f.from}`);
  if (f.until) conditions.push(Prisma.sql`r.opened<${f.until}`);
  if (f.transactions)
    conditions.push(
      f.transactions.length
        ? Prisma.sql`r.txn IN (${Prisma.join(f.transactions)})`
        : Prisma.sql`1=0`,
    );
  if (f.id) conditions.push(Prisma.sql`r.id=${f.id}`);
  if (f.kind) conditions.push(Prisma.sql`r.kind=${f.kind}`);
  // MariaDB 10.6 uses the connection collation for SHA2 and enum casts.
  // Match the persisted columns before combining them in a UNION.
  return Prisma.sql`WITH records AS (
SELECT 'online' kind, p.id, p.organizationId orgId, p.mode channel,
       COALESCE(p.method,'Paymob') COLLATE utf8mb4_unicode_ci method,
       p.createdAt opened, p.paidAt confirmed,
       CONVERT(p.status USING utf8mb4) COLLATE utf8mb4_unicode_ci state,
       p.amountBaisa amount, p.currency, p.creditsGranted credits,
       p.ledgerEntryId ledger, p.providerOrderId orderId, p.providerTransactionId txn,
       NULL reference, NULL cheque, p.lastInquiryResult lastCheck,
       _utf8mb4'ONLINE_PAYMENT' COLLATE utf8mb4_unicode_ci refType, 1 creditRate
FROM OnlinePayment p
UNION ALL
SELECT 'manual', m.id, m.organizationId, _utf8mb4'manual' COLLATE utf8mb4_unicode_ci,
       CONVERT(m.method USING utf8mb4) COLLATE utf8mb4_unicode_ci,
       m.receivedAt, m.confirmedAt,
       CONVERT(m.status USING utf8mb4) COLLATE utf8mb4_unicode_ci,
       m.amountBaisa, _utf8mb4'OMR' COLLATE utf8mb4_unicode_ci,
       COALESCE(m.creditsGranted,0), m.ledgerEntryId, NULL, NULL,
       m.reference, m.chequeNumber, NULL, _utf8mb4'MANUAL_PAYMENT' COLLATE utf8mb4_unicode_ci, m.creditsPerBaisa
FROM ManualPayment m
UNION ALL
SELECT 'inbox', CONVERT(SHA2(i.fingerprint,256) USING utf8mb4) COLLATE utf8mb4_unicode_ci,
       NULL, i.mode, _utf8mb4'Callback' COLLATE utf8mb4_unicode_ci, i.createdAt, NULL,
       _utf8mb4'UNMATCHED' COLLATE utf8mb4_unicode_ci, i.amountBaisa, i.currency,
       0, NULL, i.orderId, i.transactionId, i.outcome, NULL, NULL, NULL, NULL
FROM PaymobInbox i
), checks AS (
SELECT r.*,COALESCE(o.name,'Unmatched callback') workspace,
(r.confirmed IS NOT NULL AND r.channel IN ('live','manual') AND r.state<>'REVERSED') realPayment,
IF(r.kind='online' AND (
(SELECT COUNT(DISTINCT e.transactionId) FROM OnlinePaymentEvent e WHERE e.paymentId=r.id AND COALESCE(e.reportedOutcome,e.outcome)='PAID'
AND NOT EXISTS (SELECT 1 FROM PaymentCharge ch WHERE ch.paymentId=r.id AND ch.transactionId=e.transactionId AND ch.funded=0
 AND (SELECT COALESCE(SUM(pc.appliedBaisa),0) FROM PaymentCase pc WHERE pc.chargeId=ch.id AND pc.kind<>'DISPUTE')=ch.amountBaisa))>1
OR EXISTS(SELECT 1 FROM OnlinePaymentEvent e JOIN OnlinePayment other ON other.providerTransactionId=e.transactionId WHERE e.paymentId=r.id AND other.id<>r.id AND COALESCE(e.reportedOutcome,e.outcome)='PAID')
OR EXISTS(SELECT 1 FROM OnlinePaymentEvent e WHERE e.transactionId=r.txn AND e.paymentId<>r.id AND COALESCE(e.reportedOutcome,e.outcome)='PAID')
),'Duplicate charge',NULL) duplicateIssue,
IF(
(r.kind='manual' AND ((r.state IN ('CONFIRMED','REVERSED'))<>(r.confirmed IS NOT NULL)))
OR (r.kind='online' AND r.state<>'REVIEW' AND ((r.state IN ('PAID','TEST_PAID'))<>(r.confirmed IS NOT NULL) OR (r.state='PAID' AND r.channel<>'live') OR (r.state='TEST_PAID' AND r.channel<>'test')))
OR (SELECT COUNT(*) FROM LedgerEntry g WHERE g.referenceType=r.refType AND g.referenceId=r.id AND g.type='PAYMENT_GRANT')<>(r.confirmed IS NOT NULL AND r.channel<>'test')
OR IF(r.confirmed IS NULL OR r.channel='test',r.ledger IS NOT NULL OR r.credits<>0,
l.id IS NULL OR w.organizationId<>r.orgId OR l.type<>'PAYMENT_GRANT' OR NOT(l.referenceId<=>r.id AND l.referenceType<=>r.refType)
OR l.amountCredits<>r.credits OR r.creditRate IS NULL OR r.creditRate<=0 OR r.credits<>CAST(r.amount AS DECIMAL(40,0))*r.creditRate
OR (r.kind='manual' AND (SELECT COUNT(*) FROM LedgerEntry v WHERE v.reversalOfId=r.ledger)<>(r.state='REVERSED'))
OR (r.kind='online' AND
 (SELECT COALESCE(SUM(v.amountCredits),0) FROM LedgerEntry v WHERE v.reversalOfId=r.ledger)
 <> (SELECT COALESCE(SUM(ev.creditDelta),0) FROM PaymentCaseEvent ev JOIN PaymentCase pc ON pc.id=ev.caseId
 JOIN PaymentCharge ch ON ch.id=pc.chargeId WHERE ch.paymentId=r.id AND ev.creditDelta>0))
OR EXISTS(SELECT 1 FROM LedgerEntry v WHERE v.reversalOfId=r.ledger AND (v.type<>'REVERSAL' OR (r.kind='manual' AND v.amountCredits<>r.credits) OR v.amountCredits<=0 OR v.walletId<>l.walletId OR NOT(v.referenceId<=>r.id AND v.referenceType<=>r.refType)))
),'Ledger mismatch',NULL) ledgerIssue
FROM records r LEFT JOIN Organization o ON o.id=r.orgId LEFT JOIN User u ON u.id=o.ownerUserId LEFT JOIN LedgerEntry l ON l.id=r.ledger LEFT JOIN Wallet w ON w.id=l.walletId
WHERE ${Prisma.join(conditions, " AND ")}
), annotated AS (
SELECT checks.*,CONCAT_WS(' · ',duplicateIssue,ledgerIssue,
IF(kind='online' AND EXISTS (SELECT 1 FROM PaymentCharge ch WHERE ch.paymentId=checks.id AND
 (ch.checkResult='UNVERIFIED' OR IF(ch.voided,ch.amountBaisa,ch.refundedBaisa) <>
 (SELECT COALESCE(SUM(pc.appliedBaisa),0) FROM PaymentCase pc WHERE pc.chargeId=ch.id AND pc.kind<>'DISPUTE')
 OR EXISTS(SELECT 1 FROM PaymentCase pc WHERE pc.chargeId=ch.id AND (pc.shortfall>0 OR pc.state IN ('UNKNOWN','CONFLICT'))))),
 'Return needs review',NULL),
CASE WHEN kind='inbox' THEN 'Unmatched callback'
WHEN state='REVIEW' THEN 'Gateway review'
WHEN state='UNKNOWN' THEN 'Unknown order'
WHEN kind='online' AND state IN ('CREATING','PROCESSING','PENDING') AND opened<UTC_TIMESTAMP()-INTERVAL 35 MINUTE THEN 'Overdue confirmation'
WHEN kind='manual' AND state IN ('DRAFT','PENDING') AND opened<UTC_TIMESTAMP()-INTERVAL 7 DAY THEN 'Awaiting decision' END,
CASE WHEN lastCheck='MISMATCH' THEN 'Evidence mismatch' WHEN lastCheck='REVIEW' THEN 'Inquiry review' WHEN lastCheck='UNAVAILABLE' AND confirmed IS NULL THEN 'Inquiry unavailable' WHEN lastCheck='UNCONFIRMED' AND confirmed IS NOT NULL THEN 'Check confirmation' END) issues
FROM checks
), filtered AS (SELECT * FROM annotated ${f.exceptions ? Prisma.sql`WHERE issues<>''` : Prisma.empty})`;
}

export async function financeRows(
  filter: FinanceFilter,
  take: number,
  skip = 0,
  client: Prisma.TransactionClient = db,
) {
  return client.$queryRaw<FinanceRow[]>`${report(filter)}
SELECT kind,id,orgId,workspace,channel,method,opened,confirmed,state,CAST(amount AS CHAR) amount,currency,CAST(credits AS CHAR) credits,ledger,orderId,txn,reference,cheque,issues,lastCheck,realPayment
FROM filtered ORDER BY opened DESC,kind,id DESC LIMIT ${take} OFFSET ${skip}`;
}

export async function financeSummary(filter: FinanceFilter) {
  const [summary] = await db.$queryRaw<Summary[]>`${report(filter)}
SELECT COUNT(*) total, CAST(COALESCE(SUM(issues<>''),0) AS CHAR) exceptions,
CAST(COALESCE(SUM(IF(realPayment,amount,0)),0) AS CHAR) gross,
CAST(COALESCE(SUM(IF(realPayment AND channel='live',amount,0)),0) AS CHAR) online,
CAST(COALESCE(SUM(IF(realPayment AND channel='manual',amount,0)),0) AS CHAR) manual,
CAST(COALESCE(SUM(IF(realPayment,credits,0)),0) AS CHAR) credits,
CAST(COALESCE(SUM(realPayment),0) AS CHAR) settled,
CAST(COALESCE(SUM(channel='test'),0) AS CHAR) testCount FROM filtered`;
  if (!summary) throw new Error("Report unavailable");
  return summary;
}

export function financeTarget(kind: FinanceRow["kind"]) {
  return {
    online: "OnlinePayment",
    manual: "ManualPayment",
    inbox: "PaymobInbox",
  }[kind];
}

// A disposition records work performed. It cannot clear an exception or move money.
export async function recordFinanceReview(input: {
  id: string;
  paymentId: string;
  kind: FinanceRow["kind"];
  actorId: string;
  reason: "REVIEWED" | "ESCALATED";
}) {
  const { id, paymentId, kind, actorId, reason } = input;
  const [row] = await financeRows({ kind, id: paymentId, exceptions: true }, 1);
  if (!row) return false;
  const action =
    reason === "ESCALATED"
      ? "finance.exception_escalated"
      : "finance.exception_reviewed";
  const targetType = financeTarget(kind);
  const auditId = "finance-review-" + id;
  const event = await db.auditEvent.upsert({
    where: { id: auditId },
    update: {},
    create: {
      id: auditId,
      targetType,
      targetId: paymentId,
      actorUserId: actorId,
      action,
      organizationId: row.orgId,
      requestId: id,
      metadata: { issues: row.issues, state: row.state },
    },
    select: {
      action: true,
      actorUserId: true,
      targetType: true,
      targetId: true,
    },
  });
  return (
    event.action === action &&
    event.actorUserId === actorId &&
    event.targetType === targetType &&
    event.targetId === paymentId
  );
}
