import { hasOrganizationPermission } from "@aiwa/authz";
import { formatBaisa } from "@/lib/format-baisa";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CancelJobButton } from "@/components/studio/cancel-job-button";
import { SeedAudioResultWorkspace } from "@/components/studio/seed-audio-result-workspace";
import { JobRefresh } from "@/components/studio/job-refresh";
import { getGenerationErrorPresentation } from "@/lib/generation-error-copy";
import {
  CREATIVE_LOCALE_PRESETS,
  readCreativeLocaleIntent,
} from "@aiwa/generation/locale";
import { getCustomerJob } from "@/lib/generation-history";
import { requireOrganizationPermission } from "@/lib/request-auth";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { JobStatusLabel } from "@/components/ui/job-media";
import { PageHeader } from "@/components/ui/page-header";
import { formatBinaryBytes } from "@/lib/format-bytes";
import {
  formatDateTime,
  jobSettings,
  mediaIcon,
  mediaLabel,
} from "@/lib/job-display";

export default async function CustomerJobPage({
  params,
}: {
  params: Promise<{ organizationSlug: string; jobId: string }>;
}) {
  const { organizationSlug, jobId } = await params;
  const { session, membership } = await requireOrganizationPermission(
    organizationSlug,
    "workspace:view",
  );
  const job = await getCustomerJob(
    jobId,
    membership.organizationId,
    session.user.id,
  );
  if (!job) notFound();
  const request =
    job.request &&
    typeof job.request === "object" &&
    !Array.isArray(job.request)
      ? (job.request as Record<string, unknown>)
      : {};
  const text =
    typeof request.sourceText === "string"
      ? request.sourceText
      : typeof request.textPrompt === "string"
        ? request.textPrompt
        : typeof request.prompt === "string"
          ? request.prompt
          : typeof request.text === "string"
            ? request.text
            : null;
  const localeIntent = readCreativeLocaleIntent(request.localeIntent);
  const localePreset = CREATIVE_LOCALE_PRESETS.find(
    (preset) => preset.id === localeIntent?.preset,
  );
  const isSeedAudio =
    request.task === "seed-audio" && job.providerModelKey === "seed-audio-1.0";
  const seedAudioAsset = isSeedAudio
    ? job.assets.find(
        (asset) =>
          asset.status === "READY" && asset.mimeType.startsWith("audio/"),
      )
    : null;
  const task = typeof request.task === "string" ? request.task : null;
  const settings = jobSettings(request);
  const active = ["QUEUED", "SUBMITTED", "PROCESSING"].includes(job.status);
  const ready = job.assets.filter((asset) => asset.status === "READY");
  const studio =
    job.kind === "VIDEO" ? "video" : job.kind === "VOICE" ? "speech" : "image";
  const heldBack = BigInt(job.reservedCredits) - BigInt(job.chargedCredits);
  const times = [
    ["Created", job.createdAt],
    ["Quoted", job.quotedAt],
    ["Queued", job.queuedAt],
    ["Submitted", job.submittedAt],
    ["Completed", job.completedAt],
  ] as const;
  const error =
    job.status === "FAILED" || job.status === "MANUAL_REVIEW"
      ? getGenerationErrorPresentation({
          status: job.status,
          errorCode: job.errorCode,
          errorMessage: job.errorMessage,
        })
      : null;
  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-7 sm:px-7 lg:py-10">
        <PageHeader
          back={{
            href: `/app/${organizationSlug}/history`,
            label: "Generation history",
          }}
          title={`${mediaLabel(job.kind, task)} with ${job.model}`}
          description={
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <JobStatusLabel status={job.status} />
              <time dateTime={job.createdAt.toISOString()}>
                {formatDateTime(job.createdAt)}
              </time>
              {job.project ? (
                <Link
                  href={
                    `/app/${organizationSlug}/projects/${job.project.id}` as Route
                  }
                  className="font-semibold text-primary hover:underline"
                >
                  {job.project.name}
                </Link>
              ) : null}
              <span>by {job.creator.name}</span>
            </span>
          }
          actions={
            <>
              {active ? <JobRefresh active /> : null}
              {job.canCancel ? <CancelJobButton jobId={job.id} /> : null}
              {job.chatThreadId ? (
                <Button asChild variant="secondary">
                  <Link
                    href={
                      `/app/${organizationSlug}/conversations/${job.chatThreadId}` as Route
                    }
                  >
                    <Icon name="chat" className="size-4" /> Open conversation
                  </Link>
                </Button>
              ) : null}
              {ready[0] ? (
                <Button asChild>
                  <a href={`/api/assets/${ready[0].id}?download=1`}>
                    <Icon name="upload" className="size-4 rotate-180" />{" "}
                    Download
                  </a>
                </Button>
              ) : null}
            </>
          }
        />

        {error ? (
          <div
            role={job.status === "FAILED" ? "alert" : "status"}
            className={
              job.status === "FAILED"
                ? "rounded-2xl border border-destructive/25 bg-destructive/5 p-5"
                : "rounded-2xl border border-warning/40 bg-warning/10 p-5"
            }
          >
            <h2 className="text-sm font-semibold text-foreground">
              {error.title}
            </h2>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">
              {error.description}
            </p>
            {error.nextStep ? (
              <p className="mt-2 max-w-2xl text-sm leading-6 text-foreground">
                {error.nextStep}
              </p>
            ) : null}
            {job.errorMessage &&
            job.errorMessage.trim() !== error.description.trim() ? (
              <p className="mt-3 text-xs leading-5 text-muted-foreground">
                System note: {job.errorMessage}
              </p>
            ) : null}
            {job.status === "FAILED" ? (
              <Button asChild variant="secondary" size="sm" className="mt-4">
                <Link href={`/app/${organizationSlug}/${studio}` as Route}>
                  Open {studio === "speech" ? "voice" : studio} studio
                </Link>
              </Button>
            ) : null}
          </div>
        ) : null}

        {isSeedAudio && seedAudioAsset && job.status === "SUCCEEDED" ? (
          <SeedAudioResultWorkspace
            organizationSlug={organizationSlug}
            jobId={job.id}
            asset={{
              id: seedAudioAsset.id,
              name: seedAudioAsset.name,
              mimeType: seedAudioAsset.mimeType,
              durationMs: seedAudioAsset.durationMs,
            }}
            request={{
              sourceText: text ?? "",
              workflow:
                typeof request.workflow === "string"
                  ? request.workflow
                  : "CREATE",
              directorPreset:
                typeof request.directorPreset === "string"
                  ? request.directorPreset
                  : null,
              language:
                typeof request.language === "string" ? request.language : null,
              format:
                typeof request.format === "string" ? request.format : null,
              sampleRate:
                typeof request.sampleRate === "number"
                  ? request.sampleRate
                  : null,
            }}
            result={job.audioResult}
            canCreateTake={
              job.creator.id === session.user.id &&
              hasOrganizationPermission(membership.role, "generation:create")
            }
            takes={job.takes.map((take) => ({
              id: take.id,
              status: take.status,
              createdAt: take.createdAt.toISOString(),
              workflow: take.workflow,
              asset: take.asset,
            }))}
          />
        ) : null}
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-6">
            {isSeedAudio && seedAudioAsset ? null : ready.length ? (
              <section
                aria-label="Results"
                className={
                  ready.length > 1 ? "grid gap-4 sm:grid-cols-2" : "grid"
                }
              >
                {ready.map((asset) => (
                  <figure
                    key={asset.id}
                    className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs"
                  >
                    {asset.mimeType.startsWith("video/") ? (
                      <video
                        controls
                        playsInline
                        preload="metadata"
                        poster={
                          asset.variants.some((v) => v.kind === "POSTER")
                            ? `/api/assets/${asset.id}/variant/poster`
                            : undefined
                        }
                        src={`/api/assets/${asset.id}`}
                        className="max-h-[70vh] w-full bg-surface-sunken object-contain"
                      />
                    ) : asset.mimeType.startsWith("audio/") ? (
                      <div className="p-5">
                        <audio
                          controls
                          preload="metadata"
                          src={`/api/assets/${asset.id}`}
                          className="w-full"
                        />
                      </div>
                    ) : asset.variants.length ? (
                      <Image
                        unoptimized
                        src={`/api/assets/${asset.id}/variant/${
                          asset.variants.some((v) => v.kind === "PREVIEW")
                            ? "preview"
                            : asset.variants[0]!.kind.toLowerCase()
                        }`}
                        alt={text ? `Result for: ${text.slice(0, 160)}` : ""}
                        width={asset.width ?? 1200}
                        height={asset.height ?? 900}
                        className="max-h-[70vh] w-full bg-surface-sunken object-contain"
                      />
                    ) : (
                      <div className="grid min-h-56 place-items-center bg-surface-sunken p-6 text-center text-sm text-muted-foreground">
                        <span>
                          <Icon
                            name={mediaIcon(job.kind, task)}
                            className="mx-auto mb-3 size-8"
                          />
                          The preview is still being prepared. You can download
                          the file now.
                        </span>
                      </div>
                    )}
                    <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        {asset.width && asset.height
                          ? `${asset.width} × ${asset.height}, `
                          : ""}
                        {formatBinaryBytes(BigInt(asset.byteSize))}
                      </span>
                      <span className="flex gap-4">
                        <Link
                          href={
                            `/app/${organizationSlug}/assets?assetId=${asset.id}` as Route
                          }
                          className="inline-flex min-h-8 items-center font-semibold text-primary hover:underline"
                        >
                          Open in library
                        </Link>
                        <a
                          href={`/api/assets/${asset.id}?download=1`}
                          className="inline-flex min-h-8 items-center font-semibold text-primary hover:underline"
                        >
                          Download
                        </a>
                      </span>
                    </figcaption>
                  </figure>
                ))}
              </section>
            ) : error ? null : (
              <section className="grid min-h-56 place-items-center rounded-2xl border border-dashed border-border bg-card/60 p-8 text-center">
                <div>
                  <Icon
                    name={mediaIcon(job.kind, task)}
                    className="mx-auto size-8 text-primary"
                  />
                  <p className="mt-3 text-sm font-semibold">
                    {active ? "Still being made" : "No media was saved"}
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {active
                      ? "This page updates by itself. You can leave and come back."
                      : "This job finished without a file to show."}
                  </p>
                </div>
              </section>
            )}

            <section className="rounded-2xl border border-border bg-card p-5 shadow-xs sm:p-6">
              <h2 className="font-display text-lg font-semibold">
                {task === "transcription" ? "Transcript" : "Prompt"}
              </h2>
              {text ? (
                <p className="mt-2 max-w-prose whitespace-pre-wrap break-words text-sm leading-6">
                  {text}
                </p>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  No prompt was stored for this job.
                </p>
              )}
              {localeIntent && localePreset ? (
                <div
                  className="mt-4 flex flex-wrap gap-2 text-xs"
                  aria-label="Generation creative locale"
                >
                  <span className="rounded-full border border-border bg-muted px-3 py-1">
                    {localePreset.flag} {localePreset.name} ·{" "}
                    {localeIntent.language}
                  </span>
                  <span className="rounded-full border border-border bg-muted px-3 py-1">
                    Tone: {localeIntent.tone}
                  </span>
                  <span className="rounded-full border border-border bg-muted px-3 py-1">
                    Culture: {localeIntent.culturalContext}
                  </span>
                </div>
              ) : null}
              {settings.length ? (
                <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-border pt-5 sm:grid-cols-3">
                  {settings.map((setting) => (
                    <div key={setting.label}>
                      <dt className="text-xs text-muted-foreground">
                        {setting.label}
                      </dt>
                      <dd className="mt-0.5 break-words text-sm font-medium">
                        {setting.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </section>
          </div>

          <aside className="space-y-4 lg:sticky lg:top-6">
            <section className="rounded-2xl border border-border bg-card p-5 shadow-xs">
              <h2 className="text-sm font-semibold">Cost</h2>
              <p className="mt-2 text-2xl font-semibold tabular-nums">
                {BigInt(job.chargedCredits).toLocaleString("en-US")}{" "}
                <span className="text-sm font-medium text-muted-foreground">
                  credits
                </span>
              </p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                {job.status === "SUCCEEDED"
                  ? `Equal to ${formatBaisa(BigInt(job.chargedPriceBaisa))}.`
                  : BigInt(job.reservedCredits) > 0n
                    ? `${BigInt(job.reservedCredits).toLocaleString("en-US")} credits are on hold until this is settled.`
                    : "You were not charged."}
                {job.status === "SUCCEEDED" && heldBack > 0n
                  ? ` ${heldBack.toLocaleString("en-US")} held credits were returned.`
                  : ""}
              </p>
            </section>

            <section className="rounded-2xl border border-border bg-card p-5 shadow-xs">
              <h2 className="text-sm font-semibold">Timeline</h2>
              <dl className="mt-3 space-y-2 text-xs">
                {times
                  .filter(([, date]) => date)
                  .map(([label, date]) => (
                    <div key={label} className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="tabular-nums">{formatDateTime(date!)}</dd>
                    </div>
                  ))}
              </dl>
            </section>

            <details className="group rounded-2xl border border-border bg-card p-5 shadow-xs">
              <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold [&::-webkit-details-marker]:hidden">
                Details for support
                <Icon
                  name="chevron"
                  className="size-4 text-muted-foreground transition-transform group-open:rotate-90"
                />
              </summary>
              <dl className="mt-4 space-y-3 text-xs">
                <div>
                  <dt className="text-muted-foreground">Job reference</dt>
                  <dd className="mt-0.5 break-all font-mono">{job.id}</dd>
                </div>
                {job.errorCode ? (
                  <div>
                    <dt className="text-muted-foreground">Error code</dt>
                    <dd className="mt-0.5 break-all font-mono">
                      {job.errorCode}
                    </dd>
                  </div>
                ) : null}
                {job.parentGenerationId ? (
                  <div>
                    <dt className="text-muted-foreground">Made from</dt>
                    <dd className="mt-0.5">
                      <Link
                        href={
                          `/app/${organizationSlug}/history/${job.parentGenerationId}` as Route
                        }
                        className="font-semibold text-primary hover:underline"
                      >
                        An earlier generation
                      </Link>
                    </dd>
                  </div>
                ) : null}
                {job.kind === "VIDEO" ? (
                  <div>
                    <dt className="text-muted-foreground">Tokens used</dt>
                    <dd className="mt-0.5 tabular-nums">
                      {job.actualCompletionTokens ?? "Not reported yet"}
                    </dd>
                  </div>
                ) : null}
                {job.quotedUnits !== null ? (
                  <div>
                    <dt className="text-muted-foreground">Units</dt>
                    <dd className="mt-0.5 tabular-nums">
                      {job.quotedUnits} quoted
                      {job.actualUnits !== null
                        ? `, ${job.actualUnits} used`
                        : ""}
                      {job.billableQuantity !== null
                        ? `, ${job.billableQuantity} billable`
                        : ""}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {job.entries.length ? (
                <>
                  <h3 className="mt-5 text-xs font-semibold">
                    Credit movements
                  </h3>
                  <ol className="mt-2 space-y-1.5 text-xs">
                    {job.entries.map((entry) => (
                      <li key={entry.id} className="flex justify-between gap-3">
                        <span className="text-muted-foreground">
                          {entry.type.replaceAll("_", " ").toLowerCase()},{" "}
                          {formatDateTime(entry.createdAt)}
                        </span>
                        <strong className="tabular-nums">
                          {entry.amountCredits}
                        </strong>
                      </li>
                    ))}
                  </ol>
                </>
              ) : null}
              {job.events.length ? (
                <>
                  <h3 className="mt-5 text-xs font-semibold">Activity</h3>
                  <ol className="mt-2 space-y-1.5 text-xs text-muted-foreground">
                    {job.events.map((event, index) => (
                      <li key={`${event.action}-${index}`}>
                        {event.action
                          .replace(/^generation\./, "")
                          .replaceAll("_", " ")}
                        , {formatDateTime(event.at)}
                      </li>
                    ))}
                  </ol>
                </>
              ) : null}
            </details>
          </aside>
        </div>
      </div>
    </main>
  );
}
