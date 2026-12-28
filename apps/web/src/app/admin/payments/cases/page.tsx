import { db } from "@aiwa/db";
import { caseFilter } from "@aiwa/payments";
import Link from "next/link";
import type { Route } from "next";
import { requirePlatformPermission } from "@/lib/request-auth";
import {
  formatBaisa,
  formatCredits,
  formatMuscatDateTime,
} from "@/lib/format-baisa";
import { Button } from "@/components/ui/button";
import { Eyebrow, CreativeSurface } from "@/components/ui/creative";
import { Icon } from "@/components/ui/icon";
import { label } from "../detail";

const queues = {
  open: "Open cases",
  approval: "Approvals",
  evidence: "Evidence due",
  uncertain: "Provider checks",
  shortfall: "Shortfalls",
  history: "All cases",
};
const control =
  "mt-1 block h-11 min-w-0 w-full rounded-xl border border-input bg-background px-3 text-sm";
export default async function Cases({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; page?: string }>;
}) {
  await requirePlatformPermission("payments:read");
  const params = await searchParams;
  const now = new Date();
  const view =
    typeof params.view === "string" && Object.hasOwn(queues, params.view)
      ? params.view
      : "open";
  const page = /^[1-9]\d{0,4}$/.test(params.page ?? "")
    ? Number(params.page)
    : 1;
  const where = caseFilter(view);
  const [
    rows,
    exposure,
    events,
    disputes,
    unmatched,
    sales,
    extras,
    aged,
    overdue,
  ] = await Promise.all([
    db.paymentCase.findMany({
      where,
      orderBy:
        view === "evidence"
          ? [{ deadline: "asc" }, { id: "desc" }]
          : [{ updatedAt: "desc" }, { id: "desc" }],
      take: 26,
      skip: (page - 1) * 25,
      include: {
        charge: {
          include: {
            payment: { select: { organization: { select: { name: true } } } },
          },
        },
      },
    }),
    db.paymentCase.aggregate({
      where: { charge: { mode: "live" } },
      _sum: { heldCredits: true, shortfall: true },
    }),
    db.paymentCaseEvent.aggregate({
      where: { case: { charge: { mode: "live" } } },
      _sum: { moneyDelta: true, feeDelta: true },
    }),
    db.paymentCase.aggregate({
      where: {
        charge: { mode: "live" },
        kind: "DISPUTE",
        openChargeId: { not: null },
        appliedBaisa: 0n,
      },
      _sum: { amountBaisa: true },
    }),
    db.onlinePayment.count({
      where: { paidAt: { not: null }, status: "REVIEW" },
    }),
    db.onlinePayment.aggregate({
      where: { mode: "live", paidAt: { not: null } },
      _sum: { amountBaisa: true },
    }),
    db.paymentCharge.aggregate({
      where: { mode: "live", funded: false, verifiedAt: { not: null } },
      _sum: { amountBaisa: true },
    }),
    db.paymentCase.count({
      where: {
        heldCredits: { gt: 0n },
        createdAt: { lt: new Date(now.getTime() - 86400000) },
        charge: { mode: "live" },
      },
    }),
    db.paymentCase.count({
      where: {
        ...caseFilter("evidence"),
        deadline: { lt: now },
        charge: { mode: "live" },
      },
    }),
  ]);
  const gross =
    (sales._sum.amountBaisa ?? 0n) + (extras._sum.amountBaisa ?? 0n);
  const net =
    gross - (events._sum.moneyDelta ?? 0n) - (events._sum.feeDelta ?? 0n);
  const staff = await db.user.findMany({
    where: { id: { in: rows.map((r) => r.assigneeId) } },
    select: { id: true, name: true },
  });
  const url = (n: number) =>
    `/admin/payments/cases?view=${view}&page=${n}` as Route;
  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-8">
      <Link
        href="/admin/payments"
        className="inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-primary"
      >
        <Icon name="arrow" className="size-4 rotate-180" />
        All payments
      </Link>
      <header>
        <Eyebrow>Finance · Muscat</Eyebrow>
        <h1 className="mt-2 font-display text-3xl font-semibold sm:text-4xl">
          Refunds & disputes
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Open a confirmed payment to verify a charge or start a review.
        </p>
      </header>
      <section
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        aria-label="Live totals"
      >
        {[
          ["Net returns & losses", formatBaisa(events._sum.moneyDelta ?? 0n)],
          ["Disputed principal", formatBaisa(disputes._sum.amountBaisa ?? 0n)],
          ["Credits on hold", formatCredits(exposure._sum.heldCredits ?? 0n)],
          ["Credit shortfall", formatCredits(exposure._sum.shortfall ?? 0n)],
        ].map(([k, v]) => (
          <CreativeSurface key={k} className="p-4 sm:p-5">
            <p className="text-xs font-semibold text-muted-foreground">{k}</p>
            <p className="mt-3 break-words font-display text-2xl font-semibold tabular-nums">
              {v}
            </p>
          </CreativeSurface>
        ))}
      </section>
      <section className="rounded-2xl border border-border bg-card p-5 text-sm">
        <h2 className="font-semibold">Paymob collections · Live · All time</h2>
        <div className="mt-3 flex flex-wrap gap-x-8 gap-y-3 tabular-nums">
          {(
            [
              ["Gross including verified extra charges", gross],
              ["Returns and losses", events._sum.moneyDelta ?? 0n],
              ["Dispute fees", events._sum.feeDelta ?? 0n],
              ["Net after adjustments", net],
            ] as const
          ).map(([name, total]) => (
            <div key={name}>
              <p className="text-xs text-muted-foreground">{name}</p>
              <p className="mt-1 font-semibold">{formatBaisa(total)}</p>
            </div>
          ))}
        </div>
        {!!(aged || overdue) && (
          <p className="mt-3 text-warning">
            {aged} cases older than a day with credits held · {overdue} evidence
            deadlines missed
          </p>
        )}
      </section>
      <p className="text-xs text-muted-foreground">
        <Link
          href={"/admin/payments?status=REVIEW" as Route}
          className="font-semibold text-primary"
        >
          {unmatched} paid orders in review across modes →
        </Link>
      </p>
      <CreativeSurface className="overflow-hidden">
        <nav
          className="flex flex-wrap gap-1 border-b border-border p-3"
          aria-label="Finance queues"
        >
          {Object.entries(queues).map(([key, title]) => (
            <Link
              key={key}
              aria-current={key === view ? "page" : undefined}
              href={("/admin/payments/cases?view=" + key) as Route}
              className={
                "inline-flex min-h-10 items-center rounded-xl px-3 text-xs font-semibold " +
                (key === view
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-secondary")
              }
            >
              {title}
            </Link>
          ))}
        </nav>
        {!rows.length && (
          <div className="px-6 py-12 text-center">
            <Icon name="shield" className="mx-auto size-6 text-primary" />
            <h2 className="mt-3 font-display text-xl font-semibold">
              No cases in this view
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Switch queues or review a payment from the transaction list.
            </p>
          </div>
        )}
        {rows.slice(0, 25).map((r) => (
          <Link
            key={r.id}
            prefetch={false}
            href={
              ("/admin/payments?kind=online&id=" + r.charge.paymentId) as Route
            }
            className="grid grid-cols-2 items-center gap-3 border-b border-border p-5 text-sm hover:bg-primary/5 lg:grid-cols-[1.1fr_1fr_1fr_auto]"
          >
            <div className="min-w-0">
              <p className="truncate font-semibold">
                {r.charge.payment.organization.name}
              </p>
              <p className="text-xs text-muted-foreground">
                {label(r.kind)} · {label(r.charge.mode)}
              </p>
            </div>
            <div className="text-right lg:text-left">
              <p className="font-semibold">{label(r.state)}</p>
              <p className="text-xs text-muted-foreground">
                {staff.find((a) => a.id === r.assigneeId)?.name ??
                  "Reassign owner"}
              </p>
            </div>
            <div className="text-xs text-muted-foreground">
              {r.deadline &&
              ["EVIDENCE_REQUIRED", "REQUESTED", "REOPENED"].includes(
                r.state,
              ) ? (
                <span className="font-semibold text-warning">
                  {r.deadline < now ? "Overdue" : "Due"}{" "}
                  {formatMuscatDateTime(r.deadline)}
                </span>
              ) : (
                formatMuscatDateTime(r.updatedAt)
              )}
            </div>
            <div className="text-right font-semibold tabular-nums">
              {formatBaisa(r.amountBaisa)}
              <p className="text-xs text-muted-foreground">
                {formatCredits(r.heldCredits)} held ·{" "}
                {formatCredits(r.shortfall)} due
              </p>
            </div>
          </Link>
        ))}
        {(page > 1 || rows.length > 25) && (
          <div className="flex justify-between p-4 text-sm">
            {page > 1 && <Link href={url(page - 1)}>Previous</Link>}
            <span>Page {page}</span>
            {rows.length > 25 && <Link href={url(page + 1)}>Next</Link>}
          </div>
        )}
      </CreativeSurface>
      <CreativeSurface className="p-5">
        <h2 className="font-display text-xl font-semibold">
          Adjustment report
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Export movements by effective date in Muscat. Include up to 10,000
          events.
        </p>
        <form
          action="/api/admin/payments/cases/export"
          className="mt-4 grid items-end gap-3 text-xs font-semibold sm:grid-cols-2 lg:grid-cols-4"
        >
          <label>
            Mode
            <select name="channel" className={control}>
              <option value="live">Live</option>
              <option value="test">Test</option>
            </select>
          </label>
          <label>
            From
            <input type="date" name="from" className={control} />
          </label>
          <label>
            Through
            <input type="date" name="to" className={control} />
          </label>
          <Button>Export CSV</Button>
        </form>
      </CreativeSurface>
    </div>
  );
}
