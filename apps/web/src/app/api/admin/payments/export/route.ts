import { hasPlatformPermission } from "@aiwa/authz";
import { db } from "@aiwa/db";
import { financeRows } from "@aiwa/payments";
import { getRequestSession } from "@/lib/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { parseReport, financeCsv, exportLimit } from "@/lib/finance-report";

const limit = rateLimit({
  prefix: "finance-export",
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
  const limited = await limit.check(session.user.id);
  if (limited) return limited;
  const report = parseReport(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!report) return new Response("Invalid filters.", { status: 400 });
  const rows = await financeRows(report.filter, exportLimit + 1);
  if (rows.length > exportLimit)
    return new Response("Narrow the date range to 10,000 records or fewer.", {
      status: 422,
    });
  await db.auditEvent.create({
    data: {
      actorUserId: session.user.id,
      action: "finance.exported",
      targetType: "FinanceReport",
      metadata: { count: rows.length, exceptions: !!report.filter.exceptions },
    },
  });
  return new Response(financeCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="aiwa-finance.csv"',
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
