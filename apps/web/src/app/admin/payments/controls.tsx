"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";

export function Drawer({
  children,
  back,
  waiting,
}: {
  children: ReactNode;
  back: Route;
  waiting: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      el.close();
      document.body.style.overflow = overflow;
    };
  }, []);
  useEffect(() => {
    if (!waiting) return;
    let ticks = 0;
    const timer = setInterval(() => {
      router.refresh();
      if (++ticks >= 12) clearInterval(timer);
    }, 5000);
    return () => clearInterval(timer);
  }, [router, waiting]);
  function close() {
    router.replace(back, { scroll: false });
  }
  return (
    <dialog
      ref={dialog}
      aria-label="Transaction details"
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-xl overflow-y-auto overscroll-contain border-l border-border bg-background text-foreground shadow-2xl backdrop:bg-foreground/25 backdrop:backdrop-blur-sm"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (
          e.target === dialog.current &&
          e.clientX < e.currentTarget.getBoundingClientRect().left
        )
          close();
      }}
    >
      <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-card/95 px-5 py-3 backdrop-blur">
        <h2 className="font-display text-xl font-semibold">
          Transaction details
        </h2>
        <div className="flex gap-1">
          <Button
            size="icon"
            variant="ghost"
            aria-label="Refresh transaction"
            onClick={() => router.refresh()}
          >
            <Icon name="activity" />
          </Button>
          <Button variant="secondary" size="sm" onClick={close}>
            Close
          </Button>
        </div>
      </header>
      <div className="space-y-6 p-5 sm:p-7">{children}</div>
    </dialog>
  );
}

export function Reconcile({
  reviewKind,
  paymentId,
  waiting,
}: {
  reviewKind?: string;
  paymentId: string;
  waiting: boolean;
}) {
  const router = useRouter();
  const key = useRef("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <form
      className="space-y-3 rounded-2xl border border-border bg-card p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const reason = new FormData(e.currentTarget).get("reason");
        key.current ||= crypto.randomUUID();
        setPending(true);
        try {
          const response = await fetch("/api/admin/payments/reconcile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: key.current,
              paymentId,
              kind: reviewKind,
              reason,
            }),
          });
          if (response.ok) key.current = "";
          setMessage(
            response.status === 429
              ? "Too many checks. Try again shortly."
              : response.ok && !reviewKind
                ? ""
                : (await response.json()).message || "Request unavailable.",
          );
          router.refresh();
        } catch {
          setMessage("Could not confirm the request. Retry to check.");
        } finally {
          setPending(false);
        }
      }}
    >
      <h3 className="font-semibold">
        {reviewKind ? "Record exception review" : "Reconcile with Paymob"}
      </h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {reviewKind
          ? "Records your decision in the audit log. The exception stays open until the underlying issue clears."
          : "Checks the latest transaction. A verified live payment can grant credits once. This never charges the customer."}
      </p>
      <div className="flex flex-wrap gap-2">
        <select
          name="reason"
          aria-label={reviewKind ? "Review outcome" : "Reason for inquiry"}
          onChange={() => {
            key.current = "";
          }}
          disabled={pending || waiting}
          className="h-10 flex-1 rounded-lg border border-border bg-background px-2 text-sm"
        >
          {reviewKind ? (
            <>
              <option value="REVIEWED">Reviewed</option>
              <option value="ESCALATED">Escalated</option>
            </>
          ) : (
            <>
              <option value="MISSING_CALLBACK">Missing callback</option>
              <option value="CUSTOMER_QUERY">Customer query</option>
              <option value="DUPLICATE_CHECK">Possible duplicate</option>
            </>
          )}
        </select>
        <Button disabled={pending || waiting}>
          {waiting
            ? "Queued…"
            : pending
              ? "Requesting…"
              : reviewKind
                ? "Save review"
                : "Check Paymob"}
        </Button>
      </div>
      <p role="status" className="text-sm">
        {waiting
          ? "Waiting for the worker. Results refresh automatically for one minute."
          : message}
      </p>
    </form>
  );
}
