import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** One heading pattern for every workspace page: where, what, then what to do. */
export function PageHeader({
  title,
  description,
  back,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  back?: { href: string; label: string };
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={className}>
      {back ? (
        <Link
          href={back.href as Route}
          className="-ml-1 mb-2 inline-flex min-h-10 items-center gap-1.5 px-1 text-sm font-semibold text-muted-foreground transition-colors hover:text-primary"
        >
          <Icon name="arrow" className="size-4 rotate-180" />
          {back.label}
        </Link>
      ) : null}
      <div
        className={cn(
          "flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between",
        )}
      >
        <div className="min-w-0">
          <h1 className="font-display text-balance text-3xl font-semibold leading-[1.08] tracking-[-0.035em] text-foreground sm:text-4xl">
            {title}
          </h1>
          {description ? (
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}
