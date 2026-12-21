"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { CustomerPayment } from "@aiwa/payments";
import { Button } from "@/components/ui/button";
import { MascotScene } from "@/components/process/mascot-scene";
import { labels, money, digits, dateLabel } from "./display";

export function PaymentStatus({ payment: p }: { payment: CustomerPayment }) {
  const router = useRouter();
  const [checking, transition] = useTransition();
  const [delayed, setDelayed] = useState(false);
  const waiting = ["PENDING", "CREATING", "PROCESSING", "UNKNOWN"].includes(
    p.status,
  );
  useEffect(() => {
    if (!waiting) return;
    let count = 0;
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      if (!document.hidden) {
        router.refresh();
        count++;
      }
      if (count < 8) timer = setTimeout(refresh, count < 4 ? 5000 : 15000);
      else setDelayed(true);
    }
    timer = setTimeout(refresh, 3000);
    return () => clearTimeout(timer);
  }, [router, waiting, p.id]);
  const messages = {
    CREATING:
      "Your checkout is being prepared. Please wait before making another purchase.",
    PENDING:
      "We’re waiting for Paymob. If you closed checkout, wait for it to expire before trying again.",
    PROCESSING:
      "Your bank is processing this payment. You can leave this page and check back later.",
    UNKNOWN:
      "We couldn’t confirm checkout. Contact support before attempting another payment.",
    REVIEW:
      "Our finance team needs to verify this payment. Please share the reference below with support.",
    PAID: digits(p.credits) + " credits were added to your workspace.",
    TEST_PAID:
      "Your sandbox payment was confirmed. Your spendable balance is unchanged.",
    FAILED:
      "No credits were added. If your bank shows a debit, contact support before retrying.",
    EXPIRED:
      "This checkout has closed. If you were charged, contact support before trying again.",
  };
  const success = p.status === "PAID" || p.status === "TEST_PAID";
  return (
    <section
      role="status"
      className="flex flex-wrap items-center gap-4 rounded-3xl border border-border bg-card p-5"
    >
      <MascotScene
        kind={
          success ? "celebration" : waiting && !delayed ? "working" : "confused"
        }
        size="compact"
        className="motion-reduce:hidden"
      />
      <div className="min-w-0 flex-1 basis-52">
        <h2 className="font-display text-xl font-semibold">
          {labels[p.status]} · {money(p.amount)}
        </h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">
          {messages[p.status]}
          {p.status === "PENDING" && p.expiresAt
            ? " Check again by " + dateLabel(p.expiresAt) + " (Muscat)."
            : null}
          {waiting && delayed
            ? " Automatic checks have paused. You can refresh below."
            : ""}
        </p>
        <p className="mt-2 select-all break-all font-mono text-xs">{p.id}</p>
      </div>
      {waiting || p.status === "REVIEW" ? (
        <Button
          variant="secondary"
          disabled={checking}
          onClick={() => transition(() => router.refresh())}
        >
          {checking ? "Checking…" : "Check status"}
        </Button>
      ) : null}
    </section>
  );
}
