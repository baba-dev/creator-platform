import { db } from "@aiwa/db";
import { publishedContent } from "@aiwa/learn";
import Link from "next/link";
import { hasOrganizationPermission } from "@aiwa/authz";
import { GenerationStudio } from "@/components/studio/generation-studio";
import { Icon } from "@/components/ui/icon";
import { PageHeader } from "@/components/ui/page-header";
import { requireOrganizationPermission } from "@/lib/request-auth";
import { getAvailableStudioModels } from "@/lib/studio-model-discovery";

const pages = {
  image: {
    title: "Create an image",
    description:
      "Describe it, choose a frame and finish, and see the cost before you generate.",
    mode: "IMAGE",
  },
  video: {
    title: "Create a video",
    description:
      "Describe the shot, set its length and format, and see the cost before you generate.",
    mode: "VIDEO",
  },
  speech: {
    title: "Create a voiceover",
    description:
      "Write the script, choose a voice and pace, and see the cost before you generate.",
    mode: "VOICE",
  },
} as const;

export async function GenerationWorkspace({
  slug,
  kind,
  learnPostId,
  initialProjectId,
  initialVoiceKey,
  initialSpeechRate,
}: {
  slug: string;
  kind: keyof typeof pages;
  learnPostId?: string;
  initialProjectId?: string;
  initialVoiceKey?: string;
  initialSpeechRate?: number;
}) {
  const { membership } = await requireOrganizationPermission(
    slug,
    "workspace:view",
  );
  const guide = learnPostId
    ? await db.learnPost.findFirst({
        where: { id: learnPostId, publishedAt: { not: null } },
        select: { published: true },
      })
    : null;
  const guideContent = guide ? publishedContent(guide.published) : null;
  const initialPrompt = guideContent?.tool === kind ? guideContent.prompt : "";
  const page = pages[kind];
  const promptEnhancement =
    await getAvailableStudioModels("prompt-enhancement");
  return (
    <main className="relative min-h-screen min-w-0 bg-background px-4 py-7 text-foreground sm:px-7 lg:px-9 lg:py-10">
      <div className="creative-glow pointer-events-none absolute inset-0" />
      <div className="relative w-full min-w-0 space-y-6">
        <PageHeader
          title={page.title}
          description={page.description}
          actions={
            <Link
              href={`/app/${slug}/assets`}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border bg-card px-4 text-sm font-semibold text-foreground shadow-xs hover:border-primary/40"
            >
              <Icon name="assets" className="size-4" /> Asset library
            </Link>
          }
        />
        <GenerationStudio
          key={kind}
          organizationId={membership.organizationId}
          organizationSlug={slug}
          canGenerate={hasOrganizationPermission(
            membership.role,
            "generation:create",
          )}
          initialPrompt={initialPrompt}
          initialMode={page.mode}
          initialProjectId={initialProjectId}
          variant="advanced"
          promptEnhancementModels={promptEnhancement?.models ?? []}
          promptEnhancementDefaultModelId={
            promptEnhancement?.defaultModelId ?? null
          }
          initialVoiceKey={initialVoiceKey}
          initialSpeechRate={initialSpeechRate}
        />
      </div>
    </main>
  );
}
