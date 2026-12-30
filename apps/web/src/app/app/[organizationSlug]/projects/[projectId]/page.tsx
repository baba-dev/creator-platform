import { db } from "@aiwa/db";
import type { Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { hasOrganizationPermission } from "@aiwa/authz";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { JobStatusLabel, MediaThumb } from "@/components/ui/job-media";
import { PageHeader } from "@/components/ui/page-header";
import { StatusDot } from "@/components/ui/sketch";
import { formatDateTime, mediaLabel } from "@/lib/job-display";
import { creationPrompt } from "@/lib/recent-creations";
import { requireOrganizationPermission } from "@/lib/request-auth";

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ organizationSlug: string; projectId: string }>;
}) {
  const { organizationSlug, projectId } = await params;
  const { membership } = await requireOrganizationPermission(
    organizationSlug,
    "projects:read",
  );
  const project = await db.project.findFirst({
    where: { id: projectId, organizationId: membership.organizationId },
    include: {
      generationJobs: {
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          id: true,
          status: true,
          createdAt: true,
          requestPayload: true,
          chargedCredits: true,
          providerModel: { select: { displayName: true, mediaKind: true } },
          assets: {
            where: { status: "READY", deletedAt: null },
            orderBy: { generationOutputIndex: "asc" },
            take: 1,
            select: {
              id: true,
              variants: {
                where: { kind: { in: ["THUMBNAIL", "POSTER", "WAVEFORM"] } },
                select: { kind: true },
              },
            },
          },
        },
      },
      _count: { select: { generationJobs: true, assets: true } },
    },
  });
  if (!project) notFound();

  const canCreate =
    !project.archivedAt &&
    hasOrganizationPermission(membership.role, "generation:create");
  const studioLink = (kind: string) =>
    `/app/${organizationSlug}/${kind}?projectId=${encodeURIComponent(project.id)}` as Route;
  const jobs = project._count.generationJobs;
  const assets = project._count.assets;

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-[1400px] px-4 py-7 sm:px-7 lg:px-9 lg:py-10">
        <PageHeader
          back={{
            href: `/app/${organizationSlug}/projects`,
            label: "Projects",
          }}
          title={project.name}
          description={
            project.description || "Add a description from the Projects page."
          }
          actions={
            canCreate ? (
              <>
                <Button asChild variant="secondary">
                  <Link href={studioLink("speech")}>
                    <Icon name="voice" className="size-4" /> Voice
                  </Link>
                </Button>
                <Button asChild variant="secondary">
                  <Link href={studioLink("video")}>
                    <Icon name="video" className="size-4" /> Video
                  </Link>
                </Button>
                <Button asChild>
                  <Link href={studioLink("image")}>
                    <Icon name="image" className="size-4" /> Create image
                  </Link>
                </Button>
              </>
            ) : null
          }
        />
        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 border-y border-border py-3 text-sm text-muted-foreground">
          {project.archivedAt ? (
            <StatusDot tone="warning">Archived</StatusDot>
          ) : null}
          <span>
            <strong className="tabular-nums text-foreground">{jobs}</strong>{" "}
            {jobs === 1 ? "generation" : "generations"}
          </span>
          <span>
            <strong className="tabular-nums text-foreground">{assets}</strong>{" "}
            {assets === 1 ? "asset" : "assets"}
          </span>
          {jobs ? (
            <Link
              href={
                `/app/${organizationSlug}/history?projectId=${encodeURIComponent(project.id)}` as Route
              }
              className="ml-auto inline-flex min-h-8 items-center font-semibold text-primary hover:underline"
            >
              Full history
            </Link>
          ) : null}
        </div>

        {project.generationJobs.length ? (
          <ul className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {project.generationJobs.map((job) => (
              <li key={job.id}>
                <Link
                  href={`/app/${organizationSlug}/history/${job.id}` as Route}
                  className="group block h-full overflow-hidden rounded-2xl border border-border bg-card shadow-xs transition-colors hover:border-primary/40"
                >
                  <MediaThumb
                    asset={job.assets[0]}
                    kind={job.providerModel.mediaKind}
                    className="aspect-[4/3] w-full"
                  />
                  <span className="block p-3 sm:p-4">
                    <span className="line-clamp-2 min-h-10 text-sm font-semibold leading-5 group-hover:text-primary">
                      {creationPrompt(job.requestPayload)}
                    </span>
                    <span className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <JobStatusLabel status={job.status} />
                      <span className="text-xs text-muted-foreground">
                        {mediaLabel(job.providerModel.mediaKind)}
                      </span>
                    </span>
                    <time
                      dateTime={job.createdAt.toISOString()}
                      className="mt-1 block text-xs text-subtle-foreground"
                    >
                      {formatDateTime(job.createdAt)}
                    </time>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-6 rounded-2xl border border-dashed border-border bg-card/60 px-6 py-14 text-center">
            <Icon name="projects" className="mx-auto size-8 text-primary" />
            <h2 className="font-display mt-4 text-xl font-semibold">
              Nothing in this project yet
            </h2>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
              {canCreate
                ? "Create from here and the result is filed in this project for you."
                : "Work filed in this project will appear here."}
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
