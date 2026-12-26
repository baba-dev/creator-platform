import { afterEach, expect, it, vi } from "vitest";
import { mediaAttempt, mediaJobResult, readMediaJob } from "./media-job-client";
afterEach(() => vi.unstubAllGlobals());
const audio = {
  id: "track",
  status: "READY",
  mimeType: "audio/mpeg",
  durationMs: 12500,
};
const job = { id: "job", status: "SUCCEEDED", assets: [audio] };

it("polls the customer job envelope with the workspace and reads only a ready output", async () => {
  const fetcher = vi.fn().mockResolvedValue(
    Response.json({
      job: {
        ...job,
        assets: [{ ...audio, id: "old", status: "DELETED" }, audio],
      },
      experience: {},
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const status = await readMediaJob("org & team", "job");
  expect(fetcher).toHaveBeenCalledWith(
    "/api/generation-jobs/job?organizationId=org%20%26%20team",
    { cache: "no-store" },
  );
  expect(mediaJobResult(status, "audio")).toEqual({ assetId: "track" });
  expect(mediaJobResult(status, "video").error).toBeTruthy();
});
it("rejects a different job and top-level status responses", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ job }))
      .mockResolvedValueOnce(Response.json(job)),
  );
  await expect(readMediaJob("org", "another")).rejects.toThrow();
  await expect(readMediaJob("org", "job")).rejects.toThrow();
});
it("waits for trusted audio duration and rejects the 60 second boundary", () => {
  const waiting = { ...job, assets: [{ ...audio, durationMs: null }] };
  expect(mediaJobResult(waiting, "driving-audio")).toEqual({});
  expect(mediaJobResult(waiting, "audio").assetId).toBe("track");
  expect(mediaJobResult(job, "driving-audio").assetId).toBe("track");
  expect(
    mediaJobResult(
      { ...job, assets: [{ ...audio, durationMs: 60000 }] },
      "driving-audio",
    ).error,
  ).toBeTruthy();
  expect(
    mediaJobResult(
      { ...job, assets: [{ ...audio, id: "movie", mimeType: "video/mp4" }] },
      "video",
    ).assetId,
  ).toBe("movie");
});
it.each(["FAILED", "CANCELLED", "MANUAL_REVIEW"])(
  "stops on %s even if an asset exists",
  (status) => {
    expect(mediaJobResult({ ...job, status }, "audio").error).toBeTruthy();
  },
);
it("retains request identity during uncertain delivery and changes it for edited inputs", () => {
  const attempt = mediaAttempt(null, { text: "one" });
  expect(mediaAttempt(attempt, { text: "one" }).key).toBe(attempt.key);
  expect(mediaAttempt(attempt, { text: "two" }).key).not.toBe(attempt.key);
});
