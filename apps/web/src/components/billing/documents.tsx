import { ownerRecords, downloadsEnabled } from "@aiwa/payments";
import Link from "next/link";
import type { Route } from "next";
import { CreativeSurface, Eyebrow } from "@/components/ui/creative";
import { Icon } from "@/components/ui/icon";
import { dateLabel, digits, money } from "./display";

const titles: Record<string, string> = {
  PURCHASE: "Original receipt",
  REFUND: "Refund",
  VOID: "Card void",
  REVERSED: "Credit reversal",
  REPAID: "Manual repayment",
  LOSS: "Chargeback",
  RECOVERY: "Chargeback reversed",
};
export async function Documents({
  organizationId,
  userId,
  url,
  page,
}: {
  organizationId: string;
  userId: string;
  url: string;
  page: number;
}) {
  if (!downloadsEnabled()) return null;
  const rows = await ownerRecords(organizationId, userId, page);
  if (!rows.length && page === 1) return null;
  const link = (p: number) => (url + "?documents=" + p + "#documents") as Route;
  return (
    <section id="documents" className="scroll-mt-20 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Eyebrow>Documents · Muscat time</Eyebrow>
          <h2 className="mt-1 font-display text-2xl font-semibold tracking-tight">
            Receipts & adjustments
          </h2>
        </div>
        <span className="text-xs text-muted-foreground">
          Private to workspace owners
        </span>
      </div>
      <CreativeSurface className="divide-y divide-border overflow-hidden">
        {rows.slice(0, 10).map((r) => (
          <article
            key={r.id}
            className="grid gap-3 p-4 sm:grid-cols-[1fr_auto_auto] sm:items-center sm:gap-6 sm:p-5"
          >
            <div className="flex min-w-0 gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                <svg
                  aria-hidden
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="size-6"
                >
                  <path d="M5 3h14v18l-3-2-4 2-4-2-3 2zM9 8h6M9 12h4" />
                </svg>
              </span>
              <div className="min-w-0">
                <h3 className="font-semibold">
                  {titles[r.kind] ?? "Adjustment"}
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {dateLabel(r.effectiveAt.toISOString())} · {r.method}
                  {!r.funded ? " · Extra charge" : ""}
                  {r.historical ? " · Reconstructed" : ""}
                </p>
              </div>
            </div>
            <div className="text-sm tabular-nums sm:text-right">
              <b>{money(String(r.amountBaisa))}</b>
              <p className="text-xs text-muted-foreground">
                {r.creditChange > 0n ? "+" : ""}
                {digits(r.creditChange)} credits
              </p>
            </div>
            {r.render?.status === "READY" ? (
              <a
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 text-sm font-semibold text-primary hover:bg-primary/5"
                href={
                  "/api/organizations/" +
                  organizationId +
                  "/billing/documents/" +
                  r.id
                }
                download
                aria-label={
                  "Download " +
                  titles[r.kind] +
                  " PDF, " +
                  dateLabel(r.effectiveAt.toISOString())
                }
              >
                <Icon name="upload" className="size-4 rotate-180" />
                Download PDF
              </a>
            ) : (
              <p className="text-xs text-muted-foreground" role="status">
                {r.render?.status === "FAILED"
                  ? "PDF unavailable · Contact support"
                  : "Preparing PDF · Refresh shortly"}
              </p>
            )}
            <details className="col-span-full min-w-0 text-xs text-muted-foreground">
              <summary className="w-fit cursor-pointer py-3 font-semibold">
                Document details
              </summary>
              <div className="space-y-1 break-words rounded-xl bg-secondary/60 p-3">
                <p>
                  Issued to <bdi>{r.workspace}</bdi>
                </p>
                <p>Issued {dateLabel(r.issuedAt.toISOString())}</p>
                {r.remaining !== null && (
                  <p>
                    Remaining on original charge · {money(String(r.remaining))}
                  </p>
                )}
                <p className="break-all">Reference · {r.id}</p>
                {r.originalId && (
                  <p className="break-all">Original receipt · {r.originalId}</p>
                )}
                {r.kind === "REVERSED" && (
                  <p>Wallet reversal only. Repayment is recorded separately.</p>
                )}
                <p>Payment record only. This document is not a tax invoice.</p>
              </div>
            </details>
          </article>
        ))}
        {!rows.length && <p className="p-5 text-sm">No more documents.</p>}
      </CreativeSurface>
      <nav
        aria-label="Document pages"
        className="flex gap-4 text-sm font-semibold text-primary"
      >
        {page > 1 && (
          <Link className="py-3" href={link(page - 1)}>
            Newer documents
          </Link>
        )}
        {rows.length > 10 && (
          <Link className="py-3" href={link(page + 1)}>
            Older documents
          </Link>
        )}
      </nav>
    </section>
  );
}
