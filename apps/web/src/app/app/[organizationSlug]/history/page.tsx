import type { Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@aiwa/db";
import { getGenerationErrorPresentation } from "@/lib/generation-error-copy";
import { CREATIVE_LOCALE_PRESETS } from "@aiwa/generation/locale";
import {
  historyQuerySchema,
  listGenerationHistory,
} from "@/lib/generation-history";
import { requireOrganizationPermission } from "@/lib/request-auth";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { JobStatusLabel, MediaThumb } from "@/components/ui/job-media";
import { PageHeader } from "@/components/ui/page-header";
import { formatDateTime, mediaLabel } from "@/lib/job-display";

function HistoryErrorSummary({
  status,
  errorCode,
  errorMessage,
}: {
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
}) {
  if (status !== "FAILED" && status !== "MANUAL_REVIEW") return null;
  const error = getGenerationErrorPresentation({
    status,
    errorCode,
    errorMessage,
  });
  if (!error) return null;

  return (
    <span
      className={
        status === "FAILED"
          ? "block rounded-lg bg-destructive/5 px-3 py-2 text-xs leading-5"
          : "block rounded-lg bg-warning/10 px-3 py-2 text-xs leading-5"
      }
    >
      <span className="font-semibold text-foreground">{error.title}.</span>{" "}
      <span className="text-muted-foreground">{error.description}</span>
    </span>
  );
}

export default async function HistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { organizationSlug } = await params;
  const { session, membership } = await requireOrganizationPermission(
    organizationSlug,
    "workspace:view",
  );
  const raw = await searchParams;
  const parsed = historyQuerySchema.safeParse({
    ...Object.fromEntries(
      Object.entries(raw).filter(([, value]) => value !== ""),
    ),
    organizationId: membership.organizationId,
  });
  if (!parsed.success) notFound();
  let result;
  try {
    result = await listGenerationHistory(parsed.data, session.user.id);
  } catch {
    notFound();
  }
  if (!result) notFound();
  const [projects, creators] = await Promise.all([
    db.project.findMany({
      where: { organizationId: membership.organizationId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    membership.role === "ORGANIZATION_OWNER"
      ? db.membership.findMany({
          where: { organizationId: membership.organizationId },
          select: { user: { select: { id: true, name: true } } },
          orderBy: { createdAt: "asc" },
        })
      : Promise.resolve([]),
  ]);
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(raw))
    if (typeof value === "string" && name !== "cursor") query.set(name, value);
  const base = `/app/${organizationSlug}/history`;
  const advanced = Boolean(
    parsed.data.projectId ||
    parsed.data.creatorId ||
    parsed.data.from ||
    parsed.data.to,
  );
  const filtered = Boolean(
    advanced || parsed.data.search || parsed.data.kind || parsed.data.status,
  );
  const field = "form-control mt-1.5 px-3 text-sm";
  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-6xl px-4 py-7 sm:px-7 lg:py-10">
        <PageHeader
          title="Generation history"
          description="Everything your workspace has made, with what each one cost."
        />
        <form
          action={base}
          className="mt-6 rounded-2xl border border-border bg-card p-3 shadow-xs sm:p-4"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="min-w-0 flex-1 text-xs font-semibold">
              Search
              <span className="relative block">
                <Icon
                  name="search"
                  className="pointer-events-none absolute left-3 top-5 size-4 text-subtle-foreground"
                />
                <input
                  name="search"
                  type="search"
                  defaultValue={parsed.data.search}
                  maxLength={100}
                  placeholder="Words from a prompt, or a job reference"
                  className="form-control mt-1.5 pl-10 pr-3 text-sm font-normal"
                />
              </span>
            </label>
            <div className="grid grid-cols-2 gap-3 sm:flex">
              <label className="text-xs font-semibold sm:w-36">
                Type
                <select
                  name="kind"
                  defaultValue={parsed.data.kind ?? ""}
                  className={field + " font-normal"}
                >
                  <option value="">All types</option>
                  <option value="IMAGE">Images</option>
                  <option value="VIDEO">Videos</option>
                  <option value="VOICE">Audio</option>
                </select>
              </label>
              <label className="text-xs font-semibold sm:w-40">
                Status
                <select
                  name="status"
                  defaultValue={parsed.data.status ?? ""}
                  className={field + " font-normal"}
                >
                  <option value="">Any status</option>
                  <option value="SUCCEEDED">Ready</option>
                  <option value="QUEUED">Queued</option>
                  <option value="SUBMITTED">Sent to the model</option>
                  <option value="PROCESSING">In progress</option>
                  <option value="MANUAL_REVIEW">Needs review</option>
                  <option value="FAILED">Failed</option>
                  <option value="CANCELLED">Cancelled</option>
                </select>
              </label>
            </div>
            <Button type="submit" className="h-11">
              Search
            </Button>
          </div>
          <details open={advanced} className="group mt-2">
            <summary className="inline-flex min-h-10 cursor-pointer list-none items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
              <Icon
                name="chevron"
                className="size-3.5 transition-transform group-open:rotate-90"
              />
              Project, creator and dates
            </summary>
            <div className="grid gap-3 pb-1 pt-1 sm:grid-cols-2 lg:grid-cols-4">
              <label className="text-xs font-semibold">
                Project
                <select
                  name="projectId"
                  defaultValue={parsed.data.projectId ?? ""}
                  className={field + " font-normal"}
                >
                  <option value="">All projects</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
              {membership.role === "ORGANIZATION_OWNER" ? (
                <label className="text-xs font-semibold">
                  Creator
                  <select
                    name="creatorId"
                    defaultValue={parsed.data.creatorId ?? ""}
                    className={field + " font-normal"}
                  >
                    <option value="">Everyone</option>
                    {creators.map(({ user }) => (
                      <option key={user.id} value={user.id}>
                        {user.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className="text-xs font-semibold">
                From (Oman time)
                <input
                  name="from"
                  type="date"
                  defaultValue={parsed.data.from ?? ""}
                  className={field + " font-normal"}
                />
              </label>
              <label className="text-xs font-semibold">
                To (Oman time)
                <input
                  name="to"
                  type="date"
                  defaultValue={parsed.data.to ?? ""}
                  className={field + " font-normal"}
                />
              </label>
            </div>
          </details>
        </form>

        {filtered && result.jobs.length > 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">
            Showing filtered results.{" "}
            <Link
              href={base as Route}
              className="font-semibold text-primary hover:underline"
            >
              Clear filters
            </Link>
          </p>
        ) : null}

        {result.jobs.length === 0 ? (
          <div className="mt-6 rounded-2xl border border-dashed border-border bg-card/60 px-6 py-14 text-center">
            <Icon name="search" className="mx-auto size-8 text-primary" />
            <h2 className="font-display mt-4 text-xl font-semibold">
              {filtered ? "Nothing matches those filters" : "Nothing made yet"}
            </h2>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
              {filtered
                ? "Try fewer words, or clear the filters to see everything."
                : "Your images, videos and audio will be listed here as you create them."}
            </p>
            <Button asChild variant="secondary" className="mt-5">
              <Link
                href={
                  (filtered ? base : `/app/${organizationSlug}#create`) as Route
                }
              >
                {filtered ? "Clear filters" : "Create something"}
              </Link>
            </Button>
          </div>
        ) : (
          <ul className="mt-5 overflow-hidden rounded-2xl border border-border bg-card shadow-xs [&>li+li]:border-t">
            {result.jobs.map((job) => (
              <li key={job.id}>
                <Link
                  href={`/app/${organizationSlug}/history/${job.id}` as Route}
                  className="group grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-2 p-3 transition-colors hover:bg-primary/[0.04] focus-visible:outline-offset-[-3px] sm:grid-cols-[7rem_minmax(0,1fr)_auto] sm:p-4"
                >
                  <MediaThumb
                    asset={job.assets[0]}
                    kind={job.providerModel.mediaKind}
                    task={job.task}
                    className="aspect-[4/3] w-full rounded-xl"
                  />
                  <span className="min-w-0">
                    <span className="line-clamp-2 text-sm font-semibold leading-5 text-foreground group-hover:text-primary">
                      {job.title}
                    </span>
                    <span className="mt-1.5 block text-xs leading-5 text-muted-foreground">
                      {mediaLabel(job.providerModel.mediaKind, job.task)} with{" "}
                      {job.providerModel.displayName}
                      {job.project ? ` in ${job.project.name}` : ""}
                      {membership.role === "ORGANIZATION_OWNER"
                        ? `, by ${job.createdBy.name}`
                        : ""}
                      {job.localeIntent &&
                      job.localeIntent.preset !== "auto" ? (
                        <>
                          {" "}
                          {CREATIVE_LOCALE_PRESETS.find(
                            (preset) => preset.id === job.localeIntent?.preset,
                          )?.flag ?? "🌐"}{" "}
                          {job.localeIntent.language}
                        </>
                      ) : null}
                    </span>
                    <time
                      dateTime={job.createdAt.toISOString()}
                      className="block text-xs text-subtle-foreground"
                    >
                      {formatDateTime(job.createdAt)}
                    </time>
                  </span>
                  <span className="col-start-2 flex items-center gap-3 sm:col-start-3 sm:min-w-32 sm:flex-col sm:items-end sm:gap-1">
                    <JobStatusLabel status={job.status} />
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {job.status === "SUCCEEDED"
                        ? `${BigInt(job.chargedCredits).toLocaleString("en-US")} credits`
                        : job.status === "FAILED" || job.status === "CANCELLED"
                          ? "Not charged"
                          : `${BigInt(job.reservedCredits).toLocaleString("en-US")} credits on hold`}
                    </span>
                  </span>
                  <span className="col-span-full empty:hidden sm:col-start-2">
                    <HistoryErrorSummary
                      status={job.status}
                      errorCode={job.errorCode}
                      errorMessage={job.errorMessage}
                    />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {result.nextCursor ? (
          <div className="mt-5 flex justify-center">
            <Button asChild variant="secondary">
              <Link
                href={{
                  pathname: base,
                  query: {
                    ...Object.fromEntries(query),
                    cursor: result.nextCursor,
                  },
                }}
              >
                Show older
              </Link>
            </Button>
          </div>
        ) : null}
      </div>
    </main>
  );
}
