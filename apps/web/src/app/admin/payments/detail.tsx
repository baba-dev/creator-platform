import { DocumentHistory } from "./documents/history";
import { ChargePanel, RepaymentForm } from "./charge-panel";
import { db } from "@aiwa/db";
import {
  financeRows,
  chargeDesk,
  financeTarget,
  gatewayDiagnostics,
  type FinanceRow,
} from "@aiwa/payments";
import type { Route } from "next";
import Link from "next/link";
import {
  ConfirmPaymentForm,
  RejectPaymentForm,
  ReversePaymentForm,
} from "@/components/admin/payment-actions";
import { Eyebrow } from "@/components/ui/creative";
import {
  formatBaisa,
  formatCredits,
  formatMuscatDateTime,
} from "@/lib/format-baisa";
import { Drawer, Reconcile } from "./controls";

export function olderThanFiveMinutes(date: Date) {
  return Date.now() - date.getTime() > 300000;
}
export const label = (value: string) =>
  value.substring(0, 1).toUpperCase() +
  value.slice(1).toLowerCase().replaceAll("_", " ");
export function money(r: FinanceRow) {
  return r.currency === "OMR"
    ? formatBaisa(BigInt(r.amount))
    : r.amount + " minor units · " + r.currency;
}
export function State({ value }: { value: string }) {
  const color = ["PAID", "CONFIRMED"].includes(value)
    ? "bg-success/10 text-success"
    : ["REVIEW", "FAILED", "UNKNOWN", "REJECTED", "UNMATCHED"].includes(value)
      ? "bg-destructive/10 text-destructive"
      : ["PENDING", "PROCESSING", "CREATING", "DRAFT"].includes(value)
        ? "bg-warning/15 text-warning"
        : "bg-secondary text-muted-foreground";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${color}`}
    >
      <span className="size-1.5 rounded-full bg-current" />
      {label(value)}
    </span>
  );
}
export async function Detail({
  id,
  kind,
  manage,
  actor,
  back,
}: {
  id: string;
  kind: string;
  manage: boolean;
  actor: string;
  back: Route;
}) {
  const [r] = await financeRows({ kind, id }, 1);
  if (!r)
    return (
      <Drawer back={back} waiting={false}>
        This record is no longer in the queue. Refresh the list to see its
        latest status.
      </Drawer>
    );
  const online = r.kind === "online";
  const [events, jobs, audits, wallet, entries] = await Promise.all([
    online
      ? db.onlinePaymentEvent.findMany({
          where: { paymentId: id },
          select: {
            source: true,
            createdAt: true,
            transactionId: true,
            reportedOutcome: true,
            outcome: true,
          },
          orderBy: { createdAt: "desc" },
          take: 50,
        })
      : [],
    online
      ? db.paymentInquiry.findMany({
          where: { paymentId: id },
          orderBy: { createdAt: "desc" },
          take: 50,
          select: {
            createdAt: true,
            finishedAt: true,
            result: true,
            reason: true,
          },
        })
      : [],
    db.auditEvent.findMany({
      where: {
        targetType: financeTarget(r.kind),
        targetId: id,
      },
      select: {
        createdAt: true,
        action: true,
        actor: { select: { name: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    r.orgId
      ? db.wallet.findUnique({
          where: { organizationId: r.orgId },
          select: { balanceCache: true },
        })
      : null,
    r.orgId
      ? db.ledgerEntry.findMany({
          where: {
            referenceType: online ? "ONLINE_PAYMENT" : "MANUAL_PAYMENT",
            referenceId: id,
          },
          select: { type: true, amountCredits: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 20,
        })
      : [],
  ]);
  const [charges, admins] =
    online && manage && r.confirmed
      ? await Promise.all([
          chargeDesk(id),
          db.user.findMany({
            where: {
              disabledAt: null,
              twoFactorEnabled: true,
              emailVerified: true,
              platformRole: { in: ["FINANCE_ADMIN", "PLATFORM_OWNER"] },
            },
            select: { id: true, name: true },
            orderBy: { name: "asc" },
            take: 100,
          }),
        ])
      : [[], []];
  const waiting = jobs.some((j) => !j.finishedAt);
  const config = gatewayDiagnostics();
  const timeline = [
    ...events.map((e) => ({
      date: e.createdAt,
      title:
        (e.source === "WEBHOOK" ? "Webhook" : "Paymob inquiry") +
        " · " +
        label(e.outcome),
      detail:
        "Transaction " +
        e.transactionId +
        (e.reportedOutcome && e.reportedOutcome !== e.outcome
          ? " · Reported " + label(e.reportedOutcome)
          : ""),
    })),
    ...jobs.map((j) => ({
      date: j.finishedAt ?? j.createdAt,
      title: "Inquiry · " + label(j.result ?? "QUEUED"),
      detail: label(j.reason),
    })),
    ...audits
      .filter((a) => a.action !== "online_payment.inquiry_completed")
      .map((a) => ({
        date: a.createdAt,
        title: label(a.action.split(".").pop() ?? a.action),
        detail: a.actor?.name ?? "System",
      })),
    ...entries.map((e) => ({
      date: e.createdAt,
      title: label(e.type),
      detail: formatCredits(e.amountCredits) + " credits",
    })),
    ...(r.kind === "inbox"
      ? [
          {
            date: r.opened,
            title: "Authenticated callback",
            detail:
              "Reported " +
              label(r.reference ?? "") +
              " · Awaiting order match",
          },
        ]
      : []),
  ].sort((a, b) => +b.date - +a.date);
  return (
    <Drawer back={back} waiting={waiting}>
      <div className="space-y-3">
        <Eyebrow>{r.workspace}</Eyebrow>
        <div className="flex flex-wrap items-center gap-3">
          <p className="font-display text-3xl font-semibold tabular-nums">
            {money(r)}
          </p>
          <State value={r.state} />
        </div>
        <p className="text-sm text-muted-foreground">
          {label(r.channel)} · {r.method} · {formatMuscatDateTime(r.opened)}
        </p>
      </div>
      {r.issues && (
        <aside className="rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm">
          <strong>{r.issues}</strong>
          <p className="mt-1">
            Compare the order, transaction and wallet entries before making
            adjustments. Escalate conflicting charges to finance.
          </p>
        </aside>
      )}
      {r.issues && manage && (
        <Reconcile reviewKind={r.kind} paymentId={id} waiting={false} />
      )}
      <dl className="divide-y divide-border rounded-2xl border border-border bg-card px-4 text-sm">
        {[
          ["Payment ID", r.orgId ? r.id : null],
          ["Paymob order", r.orderId],
          ["Transaction", r.txn],
          ["Reference", !online && r.orgId ? r.reference : null],
          ["Cheque", r.cheque],
          ["Confirmed", r.confirmed ? formatMuscatDateTime(r.confirmed) : null],
          ["Credits issued", formatCredits(BigInt(r.credits))],
          ["Ledger entry", r.ledger],
          ["Latest inquiry", r.lastCheck ? label(r.lastCheck) : null],
        ].map(
          ([key, value]) =>
            value && (
              <div key={key} className="flex justify-between gap-4 py-3">
                <dt className="shrink-0 text-muted-foreground">{key}</dt>
                <dd className="text-right font-medium break-all">{value}</dd>
              </div>
            ),
        )}
      </dl>
      {r.kind !== "inbox" && r.channel !== "test" && (
        <DocumentHistory
          channel={r.kind}
          paymentId={r.id}
          paid={!!r.confirmed}
          manage={manage}
        />
      )}
      {charges.map((c) => (
        <ChargePanel
          key={c.transactionId}
          actor={actor}
          admins={admins}
          charge={c}
        />
      ))}
      {online &&
        manage &&
        (config.inquiry === "Enabled" &&
        config.mode === r.channel &&
        (r.state !== "CREATING" || olderThanFiveMinutes(r.opened)) ? (
          <Reconcile paymentId={id} waiting={waiting} />
        ) : (
          <p className="text-sm text-muted-foreground">
            Paymob inquiry is unavailable for this mode or order. Check gateway
            diagnostics.
          </p>
        ))}
      {r.kind === "manual" && r.orgId && (
        <>
          <Link
            className="text-sm font-semibold text-primary"
            href={`/admin/organizations/${r.orgId}/payments/${id}` as Route}
          >
            Open full payment record →
          </Link>
          {manage && !r.issues.includes("Ledger mismatch") && (
            <>
              {["PENDING", "DRAFT"].includes(r.state) && (
                <ConfirmPaymentForm
                  organizationId={r.orgId}
                  paymentId={id}
                  amountBaisa={r.amount}
                />
              )}
              {r.state === "PENDING" && (
                <RejectPaymentForm organizationId={r.orgId} paymentId={id} />
              )}
              {r.state === "REVERSED" &&
                !audits.some(
                  (a) => a.action === "payment.repayment_recorded",
                ) && <RepaymentForm paymentId={id} amount={r.amount} />}
              {r.state === "CONFIRMED" && (
                <ReversePaymentForm
                  organizationId={r.orgId}
                  paymentId={id}
                  creditsGranted={r.credits}
                  walletBalance={wallet?.balanceCache.toString() ?? "0"}
                />
              )}
            </>
          )}
        </>
      )}
      <section>
        <h3 className="font-display text-xl font-semibold">Recent activity</h3>
        {!timeline.length && (
          <p className="mt-2 text-sm text-muted-foreground">
            No events recorded yet.
          </p>
        )}
        <ol className="mt-4 ml-2 border-l border-border">
          {timeline.map((t, i) => (
            <li key={i} className="relative pb-5 pl-5 text-sm">
              <span className="absolute top-1.5 -left-[5px] size-2.5 rounded-full bg-primary ring-4 ring-background" />
              <p className="font-semibold">{t.title}</p>
              <p className="mt-1 break-words text-muted-foreground">
                {t.detail}
              </p>
              <time className="text-xs text-muted-foreground">
                {formatMuscatDateTime(t.date)}
              </time>
            </li>
          ))}
        </ol>
      </section>
    </Drawer>
  );
}
