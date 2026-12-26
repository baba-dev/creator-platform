import { z } from "zod";

const snapshot = z.object({
  job: z.object({
    id: z.string(),
    status: z.string(),
    errorMessage: z.string().nullish(),
    assets: z.array(
      z.object({
        id: z.string().min(1),
        status: z.string(),
        mimeType: z.string().nullish(),
        durationMs: z.number().nullish(),
      }),
    ),
  }),
});

export async function readMediaJob(organizationId: string, jobId: string) {
  const response = await fetch(
    `/api/generation-jobs/${encodeURIComponent(jobId)}?organizationId=${encodeURIComponent(organizationId)}`,
    { cache: "no-store" },
  );
  if (!response.ok) throw new Error("Could not refresh generation status.");
  const { job } = snapshot.parse(await response.json());
  if (job.id !== jobId) throw new Error("Unexpected generation status.");
  return job;
}

export function mediaJobResult(
  job: Awaited<ReturnType<typeof readMediaJob>>,
  kind: "audio" | "driving-audio" | "video",
) {
  if (job.status === "MANUAL_REVIEW")
    return {
      error:
        "This generation needs review. Credits remain reserved. Check History before submitting again.",
    };
  if (job.status === "FAILED" || job.status === "CANCELLED")
    return { error: job.errorMessage || "Generation did not complete." };
  if (job.status !== "SUCCEEDED") return {};
  const prefix = kind === "video" ? "video/" : "audio/";
  const asset = job.assets.find(
    (item) => item.status === "READY" && item.mimeType?.startsWith(prefix),
  );
  if (!asset)
    return {
      error:
        "Generation completed, but the output is unavailable. Check History.",
    };
  if (kind === "driving-audio") {
    // Metadata can arrive after the original audio is durably stored.
    if (asset.durationMs == null) return {};
    if (asset.durationMs <= 0 || asset.durationMs >= 60000)
      return {
        error:
          "The speech track was saved. Choose audio shorter than 60 seconds for the video.",
      };
  }
  return { assetId: asset.id };
}

// Preserve the key across a lost HTTP response. Clear it only after a
// definitive job outcome so polling timeouts cannot trigger a second charge.
export function mediaAttempt(
  previous: { fingerprint: string; key: string } | null,
  request: object,
) {
  const fingerprint = JSON.stringify(request);
  return previous?.fingerprint === fingerprint
    ? previous
    : { fingerprint, key: crypto.randomUUID() };
}
