"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CheckoutOptions } from "@aiwa/payments";
import { Button } from "@/components/ui/button";
import { CreativeSurface, Eyebrow } from "@/components/ui/creative";
import { Icon } from "@/components/ui/icon";
import { ProcessFeedback } from "@/components/process/process-feedback";
import { cn } from "@/lib/utils";
import { digits, money } from "./display";

const names: Record<string, string> = {
  "5": "Starter",
  "10": "Creator",
  "25": "Professional",
  "50": "Studio",
};
const fields = [
  ["first_name", "First name", "given-name"],
  ["last_name", "Last name", "family-name"],
  ["phone_number", "Phone with country code", "tel"],
  ["country", "Country code (3 letters)", "off"],
  ["city", "City", "address-level2"],
  ["state", "Governorate or state", "address-level1"],
  ["street", "Street", "address-line1"],
  ["building", "Building", "address-line2"],
  ["apartment", "Apartment or unit", "address-line3"],
  ["floor", "Floor", "off"],
] as const;
type Props = {
  options: CheckoutOptions;
  balance: string;
  organizationId: string;
  name: string;
  email: string;
};

export function Checkout({
  options,
  balance,
  organizationId,
  name,
  email,
}: Props) {
  const [selected, setSelected] = useState(options.packages[0]!);
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const key = useRef<string | null>(null);
  const lock = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const [first, ...rest] = name.trim().split(/\s+/);
  const defaults: Record<string, string | undefined> = {
    first_name: first,
    last_name: rest.join(" "),
    country: "OMN",
  };
  const test = options.mode === "test";
  // A browser may restore the original submitting form from its back-forward
  // cache when a customer leaves checkout. Re-read the outstanding order.
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted && lock.current) window.location.reload();
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);
  function step(show: boolean) {
    setDetails(show);
    setError("");
    requestAnimationFrame(() => title.current?.focus());
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (lock.current || uncertain || !details) return;
    const data = new FormData(e.currentTarget);
    const billing = Object.fromEntries(
      fields.map(([id]) => [id, String(data.get(id) ?? "").trim()]),
    );
    billing.country = billing.country!.toUpperCase();
    billing.phone_number = billing.phone_number!.replace(/[ ()-]/g, "");
    if (!/^\+[1-9]\d{7,14}$/.test(billing.phone_number)) {
      setError("Include your country code, for example +968 9123 4567.");
      return;
    }
    if (Object.values(billing).some((value) => !value)) {
      setError("Please complete every billing field.");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      key.current ??= crypto.randomUUID();
      const response = await fetch(
        "/api/organizations/" + organizationId + "/payments/paymob",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          signal: AbortSignal.timeout(25000),
          body: JSON.stringify({
            billing,
            packageId: selected.id,
            idempotencyKey: key.current,
          }),
        },
      );
      if ([400, 401, 403, 404, 429].includes(response.status)) {
        setError(
          response.status === 400
            ? "Check your billing details and phone number."
            : response.status === 429
              ? "Please wait a minute before trying again."
              : "Sign in as the workspace owner to continue.",
        );
        lock.current = false;
        setBusy(false);
        return;
      }
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (result.kind === "checkout") {
        const url = new URL(result.checkoutUrl);
        if (
          url.origin !== "https://oman.paymob.com" ||
          url.pathname !== "/unifiedcheckout/" ||
          url.username ||
          url.password
        )
          throw new Error();
        window.location.assign(url.href);
        return;
      }
      if (
        (result.kind === "unknown" || result.kind === "existing") &&
        /^[a-z0-9]{20,40}$/.test(result.paymentId)
      ) {
        window.location.replace(
          window.location.pathname + "?payment=" + result.paymentId,
        );
        return;
      }
      throw new Error();
    } catch {
      setUncertain(true);
      setBusy(false);
    }
  }
  if (uncertain)
    return (
      <CreativeSurface className="space-y-4 p-5">
        <ProcessFeedback
          kind="delayed"
          title="We couldn’t confirm checkout"
          description="Check your payment history before starting another purchase. If your bank shows a debit, contact support with the reference below."
        />
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Check payment history
        </Button>
      </CreativeSurface>
    );
  return (
    <form
      onSubmit={submit}
      className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]"
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            ref={title}
            tabIndex={-1}
            className="font-display text-2xl font-semibold tracking-tight outline-none"
          >
            {details ? "Billing details" : "Add credits"}
          </h2>
          {details ? (
            <Button
              disabled={busy}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => step(false)}
            >
              <Icon name="edit" className="size-4" />
              Change package
            </Button>
          ) : (
            <span className="text-xs text-muted-foreground">
              One-time purchase
            </span>
          )}
        </div>
        <fieldset
          hidden={details}
          disabled={details || busy}
          className="mt-4 min-w-0"
        >
          <legend className="sr-only">Choose a credit package</legend>
          <div className="grid grid-cols-2 gap-3">
            {options.packages.map((item, i) => {
              const active = selected.id === item.id;
              return (
                <label
                  key={item.id}
                  className={cn(
                    "group relative cursor-pointer overflow-hidden rounded-[22px] border bg-card p-3 shadow-xs transition-all has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring motion-safe:hover:-translate-y-0.5 sm:p-5",
                    active
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-border hover:border-primary/60",
                  )}
                >
                  <input
                    className="sr-only"
                    type="radio"
                    name="package"
                    value={item.id}
                    checked={active}
                    onChange={() => {
                      setSelected(item);
                      key.current = null;
                    }}
                  />
                  <span className="flex items-center justify-between gap-1 text-xs font-semibold sm:text-sm">
                    {names[item.id]}
                    <span
                      aria-hidden
                      className={cn(
                        "grid size-5 shrink-0 place-items-center rounded-full border",
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input",
                      )}
                    >
                      {active ? (
                        <Icon name="check" className="size-3.5" />
                      ) : null}
                    </span>
                  </span>
                  <span className="mt-4 block font-display text-2xl font-semibold tabular-nums tracking-tight sm:text-3xl">
                    {digits(item.credits)}{" "}
                    <span className="block font-sans text-xs font-medium tracking-normal text-muted-foreground sm:inline">
                      credits
                    </span>
                  </span>
                  <span className="mt-4 flex items-end justify-between gap-1 text-xs font-bold tabular-nums sm:text-sm">
                    {money(item.amount)}
                    <span
                      aria-hidden
                      className="hidden items-end gap-1 sm:flex"
                    >
                      {[0, 1, 2, 3].map((n) => (
                        <span
                          key={n}
                          className={cn(
                            "block w-1.5 -skew-x-12 rounded-full",
                            n > i
                              ? "bg-border"
                              : active
                                ? "bg-primary"
                                : "bg-muted-foreground/50",
                          )}
                          style={{ height: 8 + n * 4 }}
                        />
                      ))}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <fieldset
          disabled={!details || busy}
          hidden={!details}
          className="mt-3 min-w-0"
        >
          <legend className="sr-only">Paymob billing address</legend>
          <p className="mb-4 break-words text-sm text-muted-foreground">
            Paymob will use {email} for this purchase.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map(([id, label, auto]) => (
              <label className="min-w-0 text-xs font-semibold" key={id}>
                {label}
                <input
                  name={id}
                  autoComplete={auto}
                  type={id === "phone_number" ? "tel" : "text"}
                  required
                  maxLength={id === "country" ? 3 : 100}
                  pattern={id === "country" ? "[A-Za-z]{3}" : undefined}
                  placeholder={
                    id === "phone_number" ? "+968 9123 4567" : undefined
                  }
                  defaultValue={defaults[id]}
                  className="mt-1.5 block min-h-11 w-full rounded-[14px] border border-input bg-card px-3 text-base font-medium outline-none focus:ring-2 focus:ring-ring sm:text-sm"
                />
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <CreativeSurface
        as="aside"
        className="relative min-w-0 overflow-hidden rounded-3xl p-5 sm:p-6"
      >
        <div className="absolute inset-x-0 top-0 h-1 bg-[image:var(--gradient-spectrum)]" />
        <Eyebrow>Order summary</Eyebrow>
        <dl aria-live="polite" className="mt-5 space-y-3 text-sm tabular-nums">
          {[
            [
              names[selected.id] + " package",
              digits(selected.credits) + " credits",
            ],
            [
              test ? "Balance after test" : "Balance after payment",
              digits(BigInt(balance) + (test ? 0n : BigInt(selected.credits))),
            ],
          ].map(([label, value]) => (
            <div className="flex flex-wrap justify-between gap-1" key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-semibold">{value}</dd>
            </div>
          ))}
          <div className="mt-5 flex flex-wrap items-baseline justify-between gap-2 border-t border-dashed border-border pt-4">
            <dt>{test ? "Test total" : "Total"}</dt>
            <dd className="font-display text-2xl font-semibold tracking-tight">
              {money(selected.amount)}
            </dd>
          </div>
        </dl>
        {test ? (
          <p className="mt-3 rounded-lg bg-warning/10 p-3 text-xs font-semibold leading-5">
            Sandbox checkout. No money moves and no credits are added.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {busy ? (
          <div className="mt-4">
            <ProcessFeedback
              kind="loading"
              title="Opening Paymob"
              description="Please keep this tab open."
            />
          </div>
        ) : details ? (
          <Button type="submit" className="mt-5 w-full">
            <Icon name="shield" className="size-4" />
            {test ? "Open test checkout" : "Pay " + money(selected.amount)}
          </Button>
        ) : (
          <Button
            type="button"
            className="mt-5 w-full"
            onClick={() => step(true)}
          >
            Continue <Icon name="arrow" className="size-4" />
          </Button>
        )}
        <div className="mt-4 flex flex-wrap justify-center gap-2 text-xs font-bold">
          {options.methods.map((method) => (
            <span
              className="rounded-md border border-border px-2 py-1"
              key={method}
            >
              {method}
            </span>
          ))}
        </div>
        <p className="mt-3 text-center text-xs leading-5 text-muted-foreground">
          Payment details are entered on Paymob’s secure checkout.
        </p>
      </CreativeSurface>
    </form>
  );
}
