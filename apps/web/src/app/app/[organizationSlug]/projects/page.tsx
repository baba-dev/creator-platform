import { hasOrganizationPermission } from "@aiwa/authz";
import { db } from "@aiwa/db";

import {
  ProjectManager,
  type ProjectRow,
} from "@/components/projects/project-manager";
import { requireOrganizationPermission } from "@/lib/request-auth";

export default async function ProjectsPage({
  params,
}: {
  params: Promise<{ organizationSlug: string }>;
}) {
  const { organizationSlug } = await params;
  const { membership } = await requireOrganizationPermission(
    organizationSlug,
    "projects:read",
  );
  const projects = await db.project.findMany({
    where: { organizationId: membership.organizationId },
    orderBy: [{ archivedAt: "asc" }, { updatedAt: "desc" }],
    select: {
      id: true,
      name: true,
      description: true,
      archivedAt: true,
      createdAt: true,
      updatedAt: true,
      assets: {
        where: {
          status: "READY",
          deletedAt: null,
          mediaKind: { in: ["IMAGE", "VIDEO"] },
          variants: { some: { kind: { in: ["THUMBNAIL", "POSTER"] } } },
        },
        orderBy: { createdAt: "desc" },
        take: 3,
        select: {
          id: true,
          mediaKind: true,
          variants: {
            where: { kind: { in: ["THUMBNAIL", "POSTER"] } },
            select: { kind: true },
          },
        },
      },
      _count: { select: { generationJobs: true, assets: true } },
    },
  });
  const rows: ProjectRow[] = projects.map((project) => ({
    id: project.id,
    name: project.name,
    description: project.description,
    archivedAt: project.archivedAt?.toISOString() ?? null,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    generationCount: project._count.generationJobs,
    assetCount: project._count.assets,
    covers: project.assets,
  }));

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-[1500px] px-4 py-7 sm:px-7 lg:px-9 lg:py-10">
        <div>
          <ProjectManager
            organizationId={membership.organizationId}
            organizationSlug={organizationSlug}
            canWrite={hasOrganizationPermission(
              membership.role,
              "projects:write",
            )}
            initialProjects={rows}
          />
        </div>
      </div>
    </main>
  );
}
