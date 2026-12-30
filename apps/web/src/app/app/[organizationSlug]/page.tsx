import { hasOrganizationPermission } from "@aiwa/authz";
import { db } from "@aiwa/db";
import type { Route } from "next";
import Link from "next/link";

import { GenerationStudio } from "@/components/studio/generation-studio";
import { TemplateCard } from "@/components/templates/template-card";
import { RecentCreations } from "@/components/dashboard/recent-creations";
import { StartConversationButton } from "@/components/conversations/start-conversation-button";
import { Icon } from "@/components/ui/icon";
import { PageHeader } from "@/components/ui/page-header";
import { mediaGenerationJobFilter } from "@/lib/media-generation-query";
import { requireOrganizationPermission } from "@/lib/request-auth";
import { getAvailableStudioModels } from "@/lib/studio-model-discovery";

export default async function OrganizationWorkspacePage({
  params,
}: {
  params: Promise<{ organizationSlug: string }>;
}) {
  const { organizationSlug } = await params;
  const { session, membership } = await requireOrganizationPermission(
    organizationSlug,
    "workspace:view",
  );

  const [
    generationCount,
    projectCount,
    assetCount,
    recentJobs,
    topTemplates,
    promptEnhancement,
  ] = await Promise.all([
    db.generationJob.count({
      where: {
        organizationId: membership.organization.id,
        ...(membership.role === "ORGANIZATION_OWNER"
          ? {}
          : { createdById: session.user.id }),
      },
    }),
    db.project.count({
      where: {
        organizationId: membership.organization.id,
        archivedAt: null,
      },
    }),
    db.asset.count({
      where: {
        organizationId: membership.organization.id,
        status: "READY",
      },
    }),
    db.generationJob.findMany({
      where: {
        organizationId: membership.organization.id,
        ...(membership.role === "ORGANIZATION_OWNER"
          ? {}
          : { createdById: session.user.id }),
        ...mediaGenerationJobFilter(),
      },
      select: {
        id: true,
        status: true,
        chargedCredits: true,
        reservedCredits: true,
        requestPayload: true,
        createdAt: true,
        assets: {
          where: { status: "READY", deletedAt: null },
          select: {
            id: true,
            mimeType: true,
            variants: {
              where: { kind: { in: ["THUMBNAIL", "POSTER", "WAVEFORM"] } },
              select: { kind: true },
            },
          },
          orderBy: { generationOutputIndex: "asc" },
          take: 1,
        },
        project: { select: { name: true } },
        providerModel: {
          select: { displayName: true, mediaKind: true },
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 4,
    }),
    db.generationTemplate.findMany({
      where: {
        status: "PUBLISHED",
        mediaKind: { in: ["IMAGE", "VIDEO", "VOICE"] },
      },
      orderBy: [{ featured: "desc" }, { sortOrder: "asc" }, { name: "asc" }],
      take: 4,
      select: {
        slug: true,
        name: true,
        description: true,
        mediaKind: true,
        coverObjectKey: true,
        coverAlt: true,
        coverIcon: true,
        updatedAt: true,
      },
    }),
    getAvailableStudioModels("prompt-enhancement"),
  ]);

  const canGenerate = hasOrganizationPermission(
    membership.role,
    "generation:create",
  );
  const credits = membership.organization.wallet?.balanceCache ?? 0n;
  const firstName = session.user.name.split(/\s+/)[0] || "Creator";

  return (
    <main className="relative min-h-screen bg-background text-foreground">
      <div className="creative-glow pointer-events-none fixed inset-0" />
      <div className="paper-grid pointer-events-none fixed inset-x-0 top-0 h-[680px] opacity-35 [mask-image:linear-gradient(to_bottom,black,transparent)]" />

      <div className="mx-auto max-w-[1600px] min-w-0 px-4 py-7 sm:px-7 lg:px-9 lg:py-10">
        <PageHeader
          title={`What will we make today, ${firstName}?`}
          actions={
            canGenerate ? (
              <StartConversationButton
                organizationId={membership.organizationId}
                organizationSlug={organizationSlug}
              />
            ) : null
          }
        />

        <div className="mt-6">
          <GenerationStudio
            key={membership.organizationId}
            variant="quick"
            canGenerate={canGenerate}
            organizationId={membership.organizationId}
            organizationSlug={organizationSlug}
            promptEnhancementModels={promptEnhancement.models}
            promptEnhancementDefaultModelId={promptEnhancement.defaultModelId}
          />
        </div>

        <nav
          aria-label="Workspace overview"
          className="mt-6 grid grid-cols-2 overflow-hidden rounded-2xl border border-border bg-card shadow-xs lg:grid-cols-4"
        >
          <OverviewLink
            href={
              membership.organization.ownerUserId === session.user.id
                ? `/app/${organizationSlug}/billing`
                : null
            }
            label="Credits available"
            value={credits.toLocaleString("en-US")}
          />
          <OverviewLink
            href={`/app/${organizationSlug}/history`}
            label="Generations"
            value={generationCount.toLocaleString("en-US")}
          />
          <OverviewLink
            href={`/app/${organizationSlug}/projects`}
            label="Active projects"
            value={projectCount.toLocaleString("en-US")}
          />
          <OverviewLink
            href={`/app/${organizationSlug}/assets`}
            label="Assets in your library"
            value={assetCount.toLocaleString("en-US")}
          />
        </nav>

        <div id="projects" className="mt-6">
          <RecentCreations
            jobs={recentJobs.map((job) => ({
              id: job.id,
              status: job.status,
              createdAt: job.createdAt,
              chargedCredits: job.chargedCredits.toString(),
              reservedCredits: job.reservedCredits.toString(),
              requestPayload: job.requestPayload,
              modelName: job.providerModel.displayName,
              mediaKind: job.providerModel.mediaKind as
                "IMAGE" | "VIDEO" | "VOICE",
              asset: job.assets[0] ?? null,
            }))}
            organizationId={membership.organizationId}
            organizationSlug={organizationSlug}
          />
        </div>

        <section
          className="mt-6 rounded-[24px] border border-border bg-card/88 p-5 shadow-sm sm:p-6"
          aria-labelledby="dashboard-templates"
        >
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2
                id="dashboard-templates"
                className="font-display text-xl font-semibold text-foreground"
              >
                Start from a template
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Pick a look and the settings are filled in for you.
              </p>
            </div>
            <Link
              href={`/app/${organizationSlug}/templates`}
              className="inline-flex min-h-10 items-center text-sm font-semibold text-primary hover:underline"
            >
              All templates
            </Link>
          </div>
          {topTemplates.length ? (
            <div className="mt-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
              {topTemplates.map((template) => (
                <TemplateCard
                  key={template.slug}
                  template={{
                    ...template,
                    mediaKind: template.mediaKind as
                      "IMAGE" | "VIDEO" | "VOICE",
                    coverVersion: template.updatedAt.getTime(),
                  }}
                  organizationSlug={organizationSlug}
                  compact
                />
              ))}
            </div>
          ) : (
            <p className="mt-5 rounded-xl border border-border bg-surface-sunken p-4 text-sm text-muted-foreground">
              Published templates will appear here when available.
            </p>
          )}
        </section>

        <section className="mt-6" aria-labelledby="dashboard-studios">
          <h2
            id="dashboard-studios"
            className="font-display text-xl font-semibold text-foreground"
          >
            Open a studio
          </h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StudioPath
              slug={organizationSlug}
              kind="image"
              title="Image studio"
              detail="References, variations and edits"
              tone="bg-primary/10 text-primary"
            />
            <StudioPath
              slug={organizationSlug}
              kind="video"
              title="Video studio"
              detail="Frames, timing and composition"
              tone="bg-info/10 text-info"
            />
            <StudioPath
              slug={organizationSlug}
              kind="speech"
              title="Voice studio"
              detail="Voices, pacing and narration"
              tone="bg-accent/10 text-accent"
            />
            <StudioPath
              slug={organizationSlug}
              kind="chat"
              title="Character chat"
              detail="Personas and dialogue"
              tone="bg-success/10 text-success"
            />
          </div>
        </section>
      </div>
    </main>
  );
}

function OverviewLink({
  href,
  label,
  value,
}: {
  href: string | null;
  label: string;
  value: string;
}) {
  const className =
    "block border-border px-4 py-3.5 sm:px-5 [&:nth-child(even)]:border-l [&:nth-child(n+3)]:border-t lg:[&:nth-child(n+2)]:border-l lg:[&:nth-child(n+3)]:border-t-0";
  const content = (
    <>
      <span className="block text-xl font-semibold tabular-nums tracking-tight text-foreground">
        {value}
      </span>
      <span className="mt-0.5 block text-xs text-muted-foreground">
        {label}
      </span>
    </>
  );
  return href ? (
    <Link
      href={href as Route}
      className={`${className} transition-colors hover:bg-primary/[0.05] focus-visible:outline-offset-[-3px]`}
    >
      {content}
    </Link>
  ) : (
    <div className={className}>{content}</div>
  );
}

function StudioPath({
  slug,
  kind,
  title,
  detail,
  tone,
}: {
  slug: string;
  kind: "image" | "video" | "speech" | "chat";
  title: string;
  detail: string;
  tone: string;
}) {
  return (
    <Link
      href={`/app/${slug}/${kind}` as Route}
      className="group flex min-w-0 items-center gap-3 rounded-2xl border border-border bg-card p-3 transition hover:border-primary/40 hover:bg-primary/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span
        className={`grid size-10 shrink-0 place-items-center rounded-xl ${tone}`}
      >
        <Icon name={kind === "speech" ? "voice" : kind} className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-foreground">
          {title}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {detail}
        </span>
      </span>
      <Icon
        name="chevron"
        className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
      />
    </Link>
  );
}
