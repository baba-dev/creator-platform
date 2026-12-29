import { hasPlatformPermission } from "@aiwa/authz";
import { db } from "@aiwa/db";
import {
  financeRows,
  canSubmit,
  financeSummary,
  gatewayDiagnostics,
} from "@aiwa/payments";
import Link from "next/link";
import type { Route } from "next";
import { requirePlatformPermission } from "@/lib/request-auth";
import {
  methods,
  parseReport,
  states,
  exportLimit,
} from "@/lib/finance-report";
import {
  formatBaisa,
  formatCredits,
  formatMuscatDate,
  formatMuscatDateTime,
} from "@/lib/format-baisa";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Eyebrow } from "@/components/ui/creative";
import { RecordPaymentDialog } from "@/components/admin/payment-actions";
import { Detail, label, money, State, olderThanFiveMinutes } from "./detail";

const field =
  "h-10 min-w-0 rounded-lg border border-border bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring";
const size = 20;
const amount = (s: string) => formatBaisa(BigInt(s)).split(" ")[0];

async function Gateway() {
  const config = gatewayDiagnostics();
  const [event, job, pending, oldest, unmatched] = await Promise.all([
    db.onlinePaymentEvent.findFirst({
      where: { source: "WEBHOOK", payment: { mode: config.mode ?? "" } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
    db.paymentInquiry.findFirst({
      where: {
        finishedAt: { not: null },
        payment: { mode: config.mode ?? "" },
      },
      orderBy: { finishedAt: "desc" },
      select: { result: true, finishedAt: true },
    }),
    db.paymentInquiry.count({ where: { finishedAt: null } }),
    db.paymentInquiry.findFirst({
      where: { finishedAt: null },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    db.paymobInbox.count(),
  ]);
  const enabled = (method: string, kind: string) =>
    config.mode &&
    config.inquiry === "Enabled" &&
    canSubmit(config.mode, method, kind)
      ? "Enabled"
      : "Disabled";
  const stale = oldest && olderThanFiveMinutes(oldest.createdAt);
  const warning =
    stale ||
    unmatched ||
    config.checkout === "Invalid configuration" ||
    config.inquiry === "Check configuration" ||
    job?.result === "UNAVAILABLE";
  return (
    <details className="group rounded-2xl border border-border bg-card">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 p-4 text-sm sm:px-6">
        <Icon
          name="activity"
          className={warning ? "size-5 text-warning" : "size-5 text-primary"}
        />
        <strong>Gateway diagnostics</strong>
        <span className="text-muted-foreground">
          Paymob · {config.mode ? label(config.mode) + " · " : ""}
          {config.checkout}
        </span>
        <span className="ml-auto text-xs font-semibold">
          {warning ? "Needs attention" : pending + " queued"}
        </span>
        <Icon
          name="chevron"
          className="size-4 transition-transform group-open:rotate-180"
        />
      </summary>
      <dl className="grid gap-5 border-t border-border p-5 text-sm sm:grid-cols-2 xl:grid-cols-3">
        {[
          ["Payment methods", config.methods],
          ["Inquiry configuration", config.inquiry],
          ["Card refunds", enabled("Card", "REFUND")],
          ["Card voids", enabled("Card", "VOID")],
          ["OmanNet refunds", enabled("OmanNet", "REFUND")],
          ["Unmatched callbacks · all modes", unmatched],
          [
            "Latest webhook · current mode",
            event ? formatMuscatDateTime(event.createdAt) : "None recorded",
          ],
          [
            "Latest inquiry · current mode",
            job?.finishedAt
              ? label(job.result ?? "") +
                " · " +
                formatMuscatDateTime(job.finishedAt)
              : "None recorded",
          ],
          [
            "Worker queue · all modes",
            pending + " open" + (stale ? " · Over 5 minutes old" : ""),
          ],
        ].map(([key, value]) => (
          <div key={key}>
            <dt className="text-xs text-muted-foreground">{key}</dt>
            <dd className="mt-1 font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="px-5 pb-5 text-xs text-muted-foreground">
        Configuration and recorded activity only. Opening this panel makes no
        gateway request.
      </p>
    </details>
  );
}

async function RecordPanel({ query }: { query: string }) {
  const orgs = await db.organization.findMany({
    where: {
      status: "ACTIVE",
      ...(query
        ? {
            OR: [
              { name: { contains: query } },
              { slug: { contains: query } },
              { owner: { email: { contains: query } } },
            ],
          }
        : {}),
    },
    select: { id: true, name: true, slug: true },
    orderBy: { name: "asc" },
    take: 6,
  });
  return (
    <section className="space-y-4 rounded-2xl border border-primary/25 bg-card p-5">
      <h2 className="font-display text-xl font-semibold">
        Record cash or cheque
      </h2>
      <form className="flex gap-2">
        <input type="hidden" name="record" value="1" />
        <input
          className={field + " flex-1"}
          placeholder="Find a workspace or owner"
          aria-label="Workspace or owner"
          name="org"
          defaultValue={query}
          maxLength={80}
        />
        <Button variant="secondary">Find</Button>
      </form>
      <p className="text-xs text-muted-foreground">
        Showing up to six active workspaces. Search to narrow the list.
      </p>
      {!orgs.length && <p>No workspaces found.</p>}
      {orgs.map((o) => (
        <div
          key={o.id}
          className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3"
        >
          <div className="break-all text-sm">
            <b>{o.name}</b>
            <p className="text-muted-foreground">{o.slug}</p>
          </div>
          <RecordPaymentDialog organizationId={o.id} />
        </div>
      ))}
    </section>
  );
}

export default async function Payments({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePlatformPermission("payments:read");
  const manage = hasPlatformPermission(
    session.user.platformRole,
    "payments:manage",
  );
  const params = await searchParams;
  const parsed = parseReport(params);
  if (!parsed)
    return (
      <div className="p-8">
        Invalid filters or date range.{" "}
        <Link href="/admin/payments" className="text-primary">
          Reset filters
        </Link>
      </div>
    );
  const { page, filter, values } = parsed;
  const [rows, summary] = await Promise.all([
    financeRows(filter, size, (page - 1) * size),
    financeSummary(filter),
  ]);
  const total = Number(summary.total);
  const ratio = BigInt(summary.gross)
    ? Number((10000n * BigInt(summary.online)) / BigInt(summary.gross)) / 100
    : 0;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v) qs.set(k, String(v));
  function url(extra: Record<string, string | number> = {}): Route {
    const url = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(extra))
      if (v) url.set(k, String(v));
      else url.delete(k);
    return ("/admin/payments?" + url) as Route;
  }
  return (
    <div className="mx-auto max-w-[1500px] space-y-5 px-4 py-7 sm:px-7 lg:px-9 lg:py-9">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Eyebrow>Finance · Muscat</Eyebrow>
          <h1 className="mt-2 font-display text-4xl font-semibold tracking-tight">
            Payments
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {total <= exportLimit && total > 0 && (
            <Button variant="secondary" size="sm" asChild>
              <a href={"/api/admin/payments/export?" + qs}>
                <Icon name="upload" className="size-4 rotate-180" />
                Export CSV
              </a>
            </Button>
          )}
          {manage && (
            <Button size="sm" asChild>
              <Link href={url({ record: params.record ? "" : 1 })}>
                {params.record ? (
                  "Close form"
                ) : (
                  <>
                    <Icon name="plus" className="size-4" />
                    Record payment
                  </>
                )}
              </Link>
            </Button>
          )}
        </div>
      </header>
      {manage && params.record === "1" && (
        <RecordPanel
          query={typeof params.org === "string" ? params.org.slice(0, 80) : ""}
        />
      )}
      <section
        aria-label="Payment metrics"
        className="grid grid-cols-2 gap-3 xl:grid-cols-[1.65fr_1fr_1fr]"
      >
        <div className="relative isolate overflow-hidden rounded-3xl border border-primary/20 bg-card p-6 col-span-2 xl:col-span-1">
          <svg
            aria-hidden="true"
            viewBox="0 0 250 170"
            className="pointer-events-none absolute -top-6 -right-5 -z-10 h-48 text-primary opacity-25"
            fill="none"
            stroke="currentColor"
          >
            {Array.from({ length: 18 }, (_, i) => (
              <path
                key={i}
                d={`M ${i * 6} -10 C 150 22 ${86 + i * 4} ${175 - i * 4} 280 ${95 - i * 5}`}
              />
            ))}
          </svg>
          <p className="text-sm font-semibold">
            Collected revenue{" "}
            <span className="ml-1 text-muted-foreground">· OMR</span>
          </p>
          <p className="mt-2 break-all font-display text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl">
            {amount(summary.gross)}
          </p>
          <div className="mt-6 flex h-2 overflow-hidden rounded-full bg-secondary">
            {BigInt(summary.gross) > 0n && (
              <>
                <div className="bg-primary" style={{ width: ratio + "%" }} />
                <div className="flex-1 bg-info" />
              </>
            )}
          </div>
          <div className="mt-3 flex flex-wrap justify-between gap-2 text-xs font-medium">
            <span>
              <i className="mr-1.5 inline-block size-2 rounded-full bg-primary" />
              Paymob {amount(summary.online)}
            </span>
            <span>
              <i className="mr-1.5 inline-block size-2 rounded-full bg-info" />
              Manual {amount(summary.manual)}
            </span>
          </div>
        </div>
        <div className="rounded-3xl border border-border bg-card p-4 sm:p-6">
          <div className="flex items-center justify-between gap-2 text-sm font-semibold">
            Credits issued
            <Icon name="credits" className="size-5 text-primary" />
          </div>
          <p className="mt-4 break-all font-display text-3xl sm:text-4xl font-semibold tabular-nums">
            {formatCredits(BigInt(summary.credits))}
          </p>
          <p className="mt-5 text-xs sm:text-sm text-muted-foreground">
            {summary.settled} confirmed payments
          </p>
        </div>
        <Link
          href={url({ queue: filter.exceptions ? "" : 1, page: 1 })}
          className="group rounded-3xl border border-border bg-card p-4 sm:p-6 transition-colors hover:border-primary/50"
        >
          <div className="flex items-center justify-between gap-2 text-sm font-semibold">
            Exceptions
            <Icon
              name="shield"
              className={
                summary.exceptions === "0"
                  ? "size-5 text-success"
                  : "size-5 text-warning"
              }
            />
          </div>
          <p className="mt-4 font-display text-3xl sm:text-4xl font-semibold tabular-nums">
            {summary.exceptions}
          </p>
          <p className="mt-5 flex items-center gap-2 text-xs sm:text-sm font-semibold text-primary">
            {filter.exceptions ? "All transactions" : "Review queue"}
            <Icon
              name="arrow"
              className="size-4 transition-transform motion-safe:group-hover:translate-x-1"
            />
          </p>
        </Link>
      </section>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Figures follow the filters below and use the checkout or receipt date.
        Totals exclude reversals and test payments ({summary.testCount} test
        records). Revenue is before gateway fees.
      </p>
      <Link
        href="/admin/payments/cases"
        className="flex items-center justify-between gap-4 rounded-2xl border border-primary/20 bg-primary/5 p-4 text-sm hover:border-primary"
      >
        <span>
          <b>Refunds & disputes</b>
          <span className="mt-1 block text-xs text-muted-foreground">
            Approvals, evidence deadlines, wallet holds and adjustment reports
          </span>
        </span>
        <Icon name="arrow" className="size-5 shrink-0 text-primary" />
      </Link>
      <Link
        href={"/admin/payments/documents" as Route}
        className="flex items-center justify-between gap-4 rounded-2xl border border-border bg-card p-4 text-sm hover:border-primary"
      >
        <span>
          <b>Receipts & delivery</b>
          <span className="mt-1 block text-xs text-muted-foreground">
            Check missing records, PDF generation and email delivery
          </span>
        </span>
        <Icon name="arrow" className="size-5 text-primary" />
      </Link>
      <Gateway />
      <section className="overflow-hidden rounded-3xl border border-border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 p-5">
          <h2 className="font-display text-2xl font-semibold">
            {filter.exceptions ? "Exception queue" : "Transactions"}{" "}
            <span className="ml-1 text-base text-muted-foreground">
              {total}
            </span>
          </h2>
          <div className="flex rounded-xl bg-secondary p-1 text-xs font-semibold">
            {["All records", "Exceptions"].map((t, i) => (
              <Link
                key={t}
                href={url({ queue: i, page: 1 })}
                className={`rounded-lg px-3 py-2 ${!!i === filter.exceptions ? "bg-card shadow-sm" : "text-muted-foreground"}`}
              >
                {t}
              </Link>
            ))}
          </div>
        </header>
        <form
          className="grid grid-cols-2 gap-2 px-5 pb-5 sm:grid-cols-4 2xl:grid-cols-[2fr_repeat(5,1fr)_auto]"
          key={qs.toString()}
        >
          {filter.exceptions && <input type="hidden" name="queue" value="1" />}
          <input
            className={field + " col-span-2 2xl:col-span-1"}
            name="q"
            type="search"
            placeholder="Workspace, order or reference"
            aria-label="Search payments"
            defaultValue={values.q}
            maxLength={100}
          />
          {(
            [
              ["channel", "Channels", ["live", "manual", "test"]],
              ["status", "Statuses", states],
              ["method", "Methods", methods],
            ] as const
          ).map(([key, title, list]) => (
            <select
              className={field}
              name={key}
              key={key}
              aria-label={title}
              defaultValue={values[key]}
            >
              <option value="">All {title.toLowerCase()}</option>
              {list.map((v) => (
                <option key={v} value={v}>
                  {v === "OmanNet" ? v : label(v)}
                </option>
              ))}
            </select>
          ))}
          {(["from", "to"] as const).map((k) => (
            <label
              key={k}
              className={
                field +
                " flex items-center gap-1 px-2 text-xs text-muted-foreground"
              }
            >
              {label(k)}
              <input
                type="date"
                className="w-full min-w-0 text-foreground"
                defaultValue={values[k]}
                name={k}
              />
            </label>
          ))}
          <div className="flex gap-1 [&>*]:flex-1">
            <Button size="sm">Apply</Button>
            <Button asChild size="sm" variant="ghost">
              <Link href="/admin/payments">Reset</Link>
            </Button>
          </div>
        </form>
        {total > exportLimit && (
          <p className="px-5 pb-4 text-xs">
            Narrow the results to 10,000 records or fewer for export.
          </p>
        )}
        <div className="hidden grid-cols-[2fr_1fr_1.1fr_1fr_1fr_16px] gap-4 border-y border-border bg-secondary/45 px-5 py-3 text-xs font-semibold text-muted-foreground lg:grid">
          <span>Workspace / date</span>
          <span>Channel</span>
          <span>Status</span>
          <span className="text-right">Amount</span>
          <span className="text-right">Credits</span>
        </div>
        {rows.map((r) => (
          <Link
            key={r.kind + r.id}
            href={url({ kind: r.kind, id: r.id })}
            scroll={false}
            prefetch={false}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b border-border px-5 py-4 text-sm transition-colors hover:bg-primary/5 focus-visible:bg-primary/10 lg:grid-cols-[2fr_1fr_1.1fr_1fr_1fr_16px]"
          >
            <div className="min-w-0">
              <div className="truncate font-semibold">{r.workspace}</div>
              <p className="mt-1 text-xs text-muted-foreground">
                {formatMuscatDate(r.opened)} · {r.id.slice(-6)}
              </p>
            </div>
            <div className="row-start-2 text-xs font-semibold lg:row-auto">
              {r.kind === "manual" ? label(r.method) : r.method}
              <span className="ml-1 text-muted-foreground lg:mt-1 lg:ml-0 lg:block">
                {label(r.channel)}
              </span>
            </div>
            <div className="row-start-2 text-right lg:row-auto lg:text-left">
              <State value={r.state} />
            </div>
            <div className="col-start-2 row-start-1 text-right font-semibold tabular-nums lg:col-auto lg:row-auto">
              {money(r)}
            </div>
            <div className="hidden text-right tabular-nums lg:block">
              {r.state === "REVERSED"
                ? "Reversed"
                : formatCredits(BigInt(r.credits))}
            </div>
            <Icon
              name="arrow"
              className="hidden size-4 text-muted-foreground lg:block"
            />
            {r.issues && (
              <p className="col-span-full text-xs font-semibold text-destructive">
                {r.issues}
              </p>
            )}
          </Link>
        ))}
        {!rows.length && (
          <div className="border-t border-border px-4 py-12 text-center">
            <Icon
              name={filter.exceptions ? "check" : "search"}
              className="mx-auto mb-3 size-6 text-primary"
            />
            <h3 className="font-display text-xl font-semibold">
              {filter.exceptions
                ? "No exceptions in this view"
                : "No matching transactions"}
            </h3>
            <Link
              className="mt-2 inline-block text-sm text-primary"
              href="/admin/payments"
            >
              Show all payments
            </Link>
          </div>
        )}
        {(total > size || page > 1) && (
          <footer className="flex items-center justify-between p-4 text-sm">
            <span>
              Page {page} of {Math.max(1, Math.ceil(total / size))}
            </span>
            <div className="flex gap-4">
              {page > 1 && <Link href={url({ page: page - 1 })}>Previous</Link>}
              {page * size < total && (
                <Link href={url({ page: page + 1 })}>Next</Link>
              )}
            </div>
          </footer>
        )}
      </section>
      {typeof params.id === "string" &&
        params.id.length <= 64 &&
        typeof params.kind === "string" &&
        ["online", "manual", "inbox"].includes(params.kind) && (
          <Detail
            key={params.id}
            id={params.id}
            kind={params.kind}
            manage={manage}
            actor={session.user.id}
            back={url()}
          />
        )}
    </div>
  );
}
