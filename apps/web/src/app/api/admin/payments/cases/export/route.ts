import { hasPlatformPermission } from "@aiwa/authz";
import { db } from "@aiwa/db";
import { adjustmentEvents } from "@aiwa/payments";
import { getRequestSession } from "@/lib/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { parseReport, exportLimit } from "@/lib/finance-report";
import { escapeCsvCell } from "@/lib/csv";
import { formatMuscatCsvTimestamp as stamp } from "@/lib/format-baisa";

const limiter = rateLimit({
  prefix: "adjustment-export",
  max: 5,
  windowMs: 60000,
  failureMode: "closed",
});
export async function GET(request: Request) {
  const session = await getRequestSession(request.headers);
  if (
    !session ||
    !hasPlatformPermission(session.user.platformRole, "payments:read")
  )
    return new Response(null, { status: 403 });
  const limited = await limiter.check(session.user.id);
  if (limited) return limited;
  const query = new URL(request.url).searchParams;
  const report = parseReport(Object.fromEntries(query));
  if (
    !report ||
    report.filter.channel === "manual" ||
    [...query.keys()].some((k) => !["channel", "from", "to"].includes(k))
  )
    return new Response("Invalid filters", { status: 400 });
  const { from, until, channel } = report.filter;
  const rows = await adjustmentEvents(
    from,
    until,
    channel === "test" ? "test" : "live",
  );
  if (rows.length > exportLimit)
    return new Response("Narrow the date range to 10,000 events or fewer.", {
      status: 422,
    });
  const lines = [
    "Event ID,Effective (Muscat),Paid (Muscat),Workspace,Payment ID,Transaction,Case,Method,Mode,Funded wallet,Original baisa (context),Case baisa (context),Kind,Action,State,Refund baisa,Void baisa,Chargeback baisa,Recovery baisa,Fee change baisa,Net movement baisa,Credit debit change,Hold change,Current shortfall (context),Provider operation,Current held (context),Written off (context),Open disputed baisa (context)",
  ];
  for (const e of rows) {
    const c = e.case,
      t = c.charge,
      p = t.payment,
      d = e.moneyDelta,
      isVoid = c.kind === "VOID" || (c.kind === "EXTERNAL" && t.voided);
    lines.push(
      [
        e.id,
        stamp(e.createdAt),
        p.paidAt ? stamp(p.paidAt) : "",
        p.organization.name,
        t.paymentId,
        t.transactionId,
        c.id,
        t.method,
        t.mode,
        t.funded ? "Yes" : "No",
        t.amountBaisa,
        c.amountBaisa,
        c.kind,
        e.action,
        e.state,
        !isVoid && ["REFUND", "EXTERNAL"].includes(c.kind) ? d : 0n,
        isVoid ? d : 0n,
        c.kind === "DISPUTE" && d > 0n ? d : 0n,
        d < 0n ? -d : 0n,
        e.feeDelta,
        -d - e.feeDelta,
        e.creditDelta,
        e.holdDelta,
        c.shortfall,
        c.providerActionId,
        c.heldCredits,
        c.writtenOff,
        c.kind === "DISPUTE" && c.openChargeId && !c.appliedBaisa
          ? c.amountBaisa
          : 0n,
      ]
        .map((v) => (typeof v === "bigint" ? v.toString() : escapeCsvCell(v)))
        .join(","),
    );
  }
  await db.auditEvent.create({
    data: {
      actorUserId: session.user.id,
      targetType: "FinanceReport",
      action: "finance.adjustments_exported",
      metadata: { count: rows.length },
    },
  });
  return new Response("\ufeff" + lines.join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="aiwa-adjustments.csv"',
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
