import { Documents } from "@/components/billing/documents";
import { customerBilling, ownerAdjustments } from "@aiwa/payments";
import { cuidSchema } from "@aiwa/validation";
import type { Route } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { requireOrganizationPermission } from "@/lib/request-auth";
import { CreatorsContact } from "@/components/learn/creators-contact";
import { CreativeSurface, Eyebrow } from "@/components/ui/creative";
import { Icon } from "@/components/ui/icon";
import { Checkout } from "@/components/billing/checkout";
import { PaymentStatus } from "@/components/billing/payment-status";
import {
  digits,
  money,
  dateLabel,
  labels,
  receipt,
} from "@/components/billing/display";

export const metadata = {
  title: "Wallet & billing",
  referrer: "no-referrer" as const,
};

function CreditIllustration() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 230 148"
      className="pointer-events-none absolute right-1 top-3 w-24 min-[420px]:w-28 sm:top-1/2 sm:w-44 sm:-translate-y-1/2 lg:w-36 xl:w-52"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g transform="rotate(-10 110 80)">
        {[104, 86, 68].map((y, i) => (
          <g key={y} transform={"translate(98 " + y + ")"}>
            <path
              d="M-44 0v14a44 14 0 0 0 88 0V0"
              className={i === 2 ? "fill-accent" : "fill-primary"}
            />
            <ellipse rx="44" ry="14" className="fill-card" />
            {[-27, -20, -13, 23, 30].map((x) => (
              <path key={x} d={"M" + x + " 14v6"} />
            ))}
          </g>
        ))}
      </g>
      <g transform="translate(118 39) rotate(24)">
        <circle cx="5" cy="3" r="29" className="fill-primary" />
        <circle r="29" className="fill-highlighter" />
        <circle r="22" strokeDasharray="2 5" />
        <path
          d="M0-16Q2-2 15 0Q2 2 0 16Q-2 2-15 0Q-2-2 0-16Z"
          className="fill-card"
        />
      </g>
      <path
        d="M43 26l6 12m-25 2 14 8m-18 8 12 1m144-16q0 13 13 14-13 2-13 15-2-13-14-15 13-1 14-14Zm-4 54 12-6m-10 15 15-1"
        className="text-primary"
      />
    </svg>
  );
}

export default async function BillingPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string }>;
  searchParams: Promise<{
    payment?: string;
    page?: string;
    documents?: string;
  }>;
}) {
  const { organizationSlug } = await params;
  const { session, membership } = await requireOrganizationPermission(
    organizationSlug,
    "workspace:view",
  );
  const org = membership.organization;
  if (org.ownerUserId !== session.user.id) notFound();
  const query = await searchParams;
  const page =
    typeof query.page === "string" && /^[1-9]\d{0,4}$/.test(query.page)
      ? Number(query.page)
      : 1;
  const selected = cuidSchema.safeParse(query.payment);
  const {
    rows,
    active,
    options,
    more,
    selected: focused,
  } = await customerBilling(
    org.id,
    session.user.id,
    selected.success ? selected.data : undefined,
    page,
  );
  const adjustments = await ownerAdjustments(
    org.id,
    session.user.id,
    rows.map((row) => row.id),
  );
  const balance = (org.wallet?.balanceCache ?? 0n).toString();
  const url = "/app/" + organizationSlug + "/billing";
  return (
    <main className="relative mx-auto max-w-6xl space-y-7 px-4 py-6 sm:px-7 lg:py-9">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <Eyebrow className="truncate">{org.name}</Eyebrow>
          <h1 className="mt-2 font-display text-4xl font-semibold tracking-[-0.045em] sm:text-5xl">
            Wallet &amp; billing
          </h1>
        </div>
        <a
          href="#payments"
          className="inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-primary hover:underline"
        >
          <Icon name="activity" className="size-4" />
          Payment history
        </a>
      </header>
      <CreativeSurface className="relative isolate overflow-hidden rounded-3xl border-primary/20 p-6 sm:p-8">
        <div className="creative-glow absolute inset-0 -z-10" />
        <div className="paper-dots absolute inset-y-0 right-0 -z-10 w-1/2 opacity-60" />
        <div className="sm:pr-44 xl:pr-56">
          <div className="pr-16 sm:pr-0">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Icon name="credits" className="size-5 text-primary" />
              Available balance
            </div>
            <p className="mt-2 flex flex-wrap items-baseline gap-x-3 font-display text-4xl font-semibold tracking-tight sm:text-5xl">
              <span className="break-all tabular-nums">{digits(balance)}</span>
              <span className="text-xl font-medium text-muted-foreground">
                credits
              </span>
            </p>
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            Shared across your workspace · 1,000 credits per OMR
          </p>
        </div>
        <CreditIllustration />
      </CreativeSurface>
      {focused && focused.id !== active?.id ? (
        <PaymentStatus key={focused.id} payment={focused} />
      ) : null}
      {active ? (
        <PaymentStatus key={active.id} payment={active} />
      ) : options ? (
        <Checkout
          key={org.id + options.mode}
          organizationId={org.id}
          name={session.user.name}
          email={session.user.email}
          balance={balance}
          options={options}
        />
      ) : (
        <CreativeSurface className="p-6">
          <h2 className="font-display text-xl font-semibold">
            Need more credits?
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Online checkout is unavailable. Contact Aiwa to arrange a manual
            top-up.
          </p>
          <CreatorsContact />
        </CreativeSurface>
      )}
      <details className="rounded-xl border border-border bg-card p-4 text-sm">
        <summary className="cursor-pointer font-semibold">
          Request a payment investigation
        </summary>
        <p className="mt-2">
          Include the receipt reference and amount when contacting Aiwa. Keep
          card details private. A review does not guarantee a refund.
        </p>
        <CreatorsContact />
      </details>
      <Documents
        organizationId={org.id}
        userId={session.user.id}
        url={url}
        page={
          typeof query.documents === "string" &&
          /^[1-9]\d{0,4}$/.test(query.documents)
            ? Number(query.documents)
            : 1
        }
      />
      <section id="payments" className="scroll-mt-20">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-2xl font-semibold tracking-tight">
            Online payments
          </h2>
          <span className="text-xs text-muted-foreground">
            Muscat time · OMR
          </span>
        </div>
        <CreativeSurface className="divide-y divide-border overflow-hidden rounded-2xl">
          {rows.length ? (
            rows.map((row) => {
              const changes = adjustments.filter((a) => a.paymentId === row.id);
              const net =
                BigInt(row.amount) -
                changes.reduce((n, a) => n + (a.funded ? a.returned : 0n), 0n);
              const original = receipt(
                changes.length &&
                  row.status === "REVIEW" &&
                  row.paidAt &&
                  !row.test &&
                  BigInt(row.credits) > 0n
                  ? { ...row, status: "PAID" }
                  : row,
                org.name,
              );
              const copy =
                original && changes.length
                  ? [
                      original,
                      "",
                      "Payment adjustments",
                      ...changes.map((a) =>
                        [
                          dateLabel(a.date.toISOString()),
                          a.title,
                          a.status,
                          money(a.amount.toString()),
                          a.funded ? "Original charge" : "Extra charge",
                          digits(a.held) + " credits held",
                          digits(a.reversed) + " credits reversed",
                        ].join(" · "),
                      ),
                      "Remaining original charge  " + money(net.toString()),
                    ].join("\n")
                  : original;
              return (
                <article
                  key={row.id}
                  className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 p-5 text-sm xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_auto_auto]"
                >
                  <div className="col-span-2 min-w-0 sm:col-span-1">
                    <div className="flex flex-wrap gap-2 font-semibold">
                      {dateLabel(row.createdAt)}{" "}
                      {row.test ? (
                        <span className="text-warning">Test</span>
                      ) : null}
                    </div>
                    <p className="mt-1 select-all break-all font-mono text-xs text-muted-foreground">
                      {row.id}
                    </p>
                  </div>
                  <div className="col-span-2 sm:col-span-1">
                    <p className="font-semibold tabular-nums">
                      {money(row.amount)} · {row.method ?? "Paymob"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {digits(row.credits)} credits added
                    </p>
                  </div>
                  <Link
                    href={
                      (url + "?payment=" + row.id + "&page=" + page) as Route
                    }
                    prefetch={false}
                    className="inline-flex min-h-10 items-center gap-1 font-semibold text-primary hover:underline"
                  >
                    {labels[row.status]}
                    <Icon name="chevron" className="size-4" />
                  </Link>
                  <div className="min-w-24 text-right">
                    {copy ? (
                      <a
                        className="inline-flex min-h-10 items-center gap-2 font-semibold hover:underline"
                        download={"Aiwa-" + row.id + ".txt"}
                        href={
                          "data:text/plain;charset=utf-8," +
                          encodeURIComponent(copy)
                        }
                      >
                        <Icon name="upload" className="size-4 rotate-180" />
                        Text receipt
                      </a>
                    ) : null}
                  </div>
                  {changes.length > 0 && (
                    <section className="col-span-full mt-2 space-y-3 rounded-xl bg-secondary/60 p-4 text-xs">
                      <h3 className="font-semibold">
                        Payment adjustments · {money(net.toString())} remaining
                        on original charge
                      </h3>
                      {changes.map((a, i) => (
                        <div key={i}>
                          <p className="font-semibold">
                            {a.title} · {money(a.amount.toString())} ·{" "}
                            {a.status}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            {dateLabel(a.date.toISOString())} ·{" "}
                            {a.funded ? "Original charge" : "Extra charge"} ·{" "}
                            {digits(a.held)} held · {digits(a.reversed)} credits
                            reversed
                          </p>
                        </div>
                      ))}
                      <p>
                        Confirmed refunds may take additional time to appear at
                        your bank.
                      </p>
                      <CreatorsContact />
                    </section>
                  )}
                </article>
              );
            })
          ) : (
            <p className="p-6 text-sm text-muted-foreground">
              {page === 1
                ? "Your first online purchase and receipt will appear here."
                : "No more payments."}
            </p>
          )}
        </CreativeSurface>
        <nav
          aria-label="Payment pages"
          className="mt-2 flex gap-5 text-sm font-semibold text-primary"
        >
          {page > 1 ? (
            <Link
              href={(url + "?page=" + (page - 1) + "#payments") as Route}
              className="py-3"
            >
              Newer payments
            </Link>
          ) : null}
          {more ? (
            <Link
              href={(url + "?page=" + (page + 1) + "#payments") as Route}
              className="py-3"
            >
              Older payments
            </Link>
          ) : null}
        </nav>
        {options || active ? (
          <footer className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border py-4 text-sm">
            <span>Need help with a payment? Have your reference ready.</span>
            <CreatorsContact />
          </footer>
        ) : null}
      </section>
    </main>
  );
}
