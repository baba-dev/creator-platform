import { db } from "@aiwa/db";
import { ProviderRequestError } from "@aiwa/providers";

/** How long a job may wait for provider capacity before credits are returned. */
export const RATE_LIMIT_RETRY_WINDOW_MS = 10 * 60_000;
export const RATE_LIMITED_CODE = "PROVIDER_RATE_LIMITED";
export const RATE_LIMITED_MESSAGE =
  "The provider is at capacity. Credits released; please try again shortly.";

/**
 * A rate-limit response proves the provider did not accept the request, so it
 * is safe to submit again. Returns the job to the durable queue while its
 * window is open; the dispatcher republishes QUEUED rows. "expired" means the
 * caller must fail the job, and "not-limited" that another rule applies.
 */
export async function requeueRateLimitedJob(
  job: { id: string; queuedAt?: Date | null },
  error: unknown,
): Promise<"requeued" | "expired" | "not-limited"> {
  if (!(error instanceof ProviderRequestError) || !error.rateLimited)
    return "not-limited";
  const queuedAt = job.queuedAt?.getTime() ?? 0;
  if (Date.now() - queuedAt >= RATE_LIMIT_RETRY_WINDOW_MS) return "expired";
  await db.generationJob.updateMany({
    where: { id: job.id, status: "SUBMITTED" },
    data: {
      status: "QUEUED",
      submittedAt: null,
      errorCode: RATE_LIMITED_CODE,
    },
  });
  return "requeued";
}
