"use client";
import { createContext, useContext, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

const BillingContext = createContext<{
  href: string;
  available: boolean;
} | null>(null);
export function BillingProvider({
  slug,
  available,
  children,
}: {
  slug: string | null;
  available: boolean;
  children: ReactNode;
}) {
  return (
    <BillingContext.Provider
      value={slug ? { href: "/app/" + slug + "/billing", available } : null}
    >
      {children}
    </BillingContext.Provider>
  );
}

export function BillingLink({
  onClick,
  className,
  newTab = false,
}: {
  onClick?: () => void;
  className?: string;
  newTab?: boolean;
}) {
  const billing = useContext(BillingContext);
  if (!billing) return null;
  return (
    <Link
      href={billing.href as Route}
      onClick={onClick}
      prefetch={false}
      target={newTab ? "_blank" : undefined}
      rel={newTab ? "noopener noreferrer" : undefined}
      className={cn(
        "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-primary transition hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-ring",
        className,
      )}
    >
      <Icon
        name={billing.available ? "plus" : "credits"}
        className="size-4"
        aria-hidden
      />
      {billing.available ? "Add credits" : "Wallet & billing"}
      {newTab ? (
        <>
          <Icon name="external" className="size-3.5" aria-hidden />
          <span className="sr-only"> (opens in a new tab)</span>
        </>
      ) : null}
    </Link>
  );
}
