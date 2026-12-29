import { hasPlatformPermission } from "@aiwa/authz";
import {
  billingQueue,
  billingViews,
  captureEnabled,
  renderEnabled,
  downloadsEnabled,
} from "@aiwa/payments";
import type { Route } from "next";
import Link from "next/link";
import { requirePlatformPermission } from "@/lib/request-auth";
import { formatMuscatDateTime } from "@/lib/format-baisa";
import { CreativeSurface, Eyebrow } from "@/components/ui/creative";
import { DocumentAction } from "./action";

export default async function BillingDesk({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; page?: string }>;
}) {
  const session = await requirePlatformPermission("payments:read");
  const params = await searchParams;
  const view = billingViews.find((k) => k === params.view) ?? "missing";
  const page =
    typeof params.page === "string" && /^[1-9]\d{0,4}$/.test(params.page)
      ? Number(params.page)
      : 1;
  const rows = await billingQueue(view, page);
  const options = {
    missing: "Missing documents",
    render: "Failed PDFs",
    delivery: "Delivery issues",
    stale: "Overdue",
    recent: "All records",
  };
  const targets = Array.from(
    new Map(
      rows
        .slice(0, 20)
        .map(({ channel, paymentId }) => [
          channel + paymentId,
          { channel, paymentId },
        ]),
    ).values(),
  ).slice(0, 10);
  const groups = new Map<string, { name: string; count: number }>();
  for (const t of targets) {
    const row = rows.find(
      (r) => r.channel === t.channel && r.paymentId === t.paymentId,
    )!;
    const key = row.organizationId + ":" + row.channel;
    const name =
      row.workspace +
      " · " +
      (row.channel === "online" ? "Paymob live" : "Manual");
    groups.set(key, { name, count: (groups.get(key)?.count ?? 0) + 1 });
  }
  const url = (key: string, n = 1) =>
    ("/admin/payments/documents?view=" + key + "&page=" + n) as Route;
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-8">
      <Link
        className="inline-flex min-h-11 items-center text-sm font-semibold text-primary"
        href="/admin/payments"
      >
        ← All payments
      </Link>
      <header>
        <Eyebrow>Finance · Muscat</Eyebrow>
        <h1 className="my-2 font-display text-3xl font-semibold">
          Receipts & delivery
        </h1>
        <p className="text-sm text-muted-foreground">
          Compare posted events with issued documents. Open a payment to review
          its history.
        </p>
      </header>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Capture", captureEnabled() ? "On" : "Off"],
          ["Rendering", renderEnabled() ? "On" : "Paused"],
          ["Downloads", downloadsEnabled() ? "On" : "Off"],
          [
            "Email",
            process.env.BILLING_EMAIL_MODE === "live"
              ? "Live"
              : process.env.BILLING_EMAIL_MODE === "allowlist"
                ? "Allowlist"
                : "Paused",
          ],
        ].map(([k, v]) => (
          <CreativeSurface key={k} className="p-4">
            <p className="text-xs text-muted-foreground">{k}</p>
            <b>{v}</b>
          </CreativeSurface>
        ))}
      </div>
      <CreativeSurface className="divide-y divide-border">
        <nav aria-label="Document queues" className="flex flex-wrap gap-1 p-3">
          {billingViews.map((k) => (
            <Link
              key={k}
              href={url(k)}
              aria-current={view === k ? "page" : undefined}
              className={
                "inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold " +
                (view === k
                  ? "bg-primary/10 text-primary"
                  : "hover:bg-secondary")
              }
            >
              {options[k]}
            </Link>
          ))}
        </nav>
        {view === "missing" && targets.length > 0 && (
          <div className="space-y-3 p-5 text-sm">
            <p>
              Preview only · {targets.length} payments in this batch. Each
              checked payment includes its linked adjustments.
            </p>
            <ul className="text-xs text-muted-foreground">
              {Array.from(groups, ([key, g]) => (
                <li key={key}>
                  {g.name} · {g.count}
                </li>
              ))}
            </ul>
            {captureEnabled() &&
              hasPlatformPermission(
                session.user.platformRole,
                "payments:manage",
              ) && <DocumentAction action="BACKFILL" targets={targets} />}
          </div>
        )}
        {rows.slice(0, 20).map((r, i) => (
          <Link
            className="grid min-w-0 gap-1 p-5 text-sm hover:bg-secondary sm:grid-cols-3"
            key={i}
            href={
              ("/admin/payments?kind=" +
                r.channel +
                "&id=" +
                r.paymentId) as Route
            }
          >
            <b className="break-words">{r.workspace}</b>
            <span>
              {r.reason} · {r.channel}
            </span>
            <span className="text-muted-foreground">
              {formatMuscatDateTime(r.effective)}
            </span>
          </Link>
        ))}
        {!rows.length && (
          <div className="p-8 text-center text-sm text-muted-foreground">
            No records in this queue.
          </div>
        )}
      </CreativeSurface>
      <nav
        className="flex gap-6 text-sm font-semibold text-primary"
        aria-label="Queue pages"
      >
        {page > 1 && <Link href={url(view, page - 1)}>Previous page</Link>}
        {rows.length > 20 && <Link href={url(view, page + 1)}>Next page</Link>}
      </nav>
    </main>
  );
}
