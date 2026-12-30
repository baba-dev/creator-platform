import { describe, expect, it } from "vitest";

import {
  formatDateTime,
  jobSettings,
  jobStatus,
  mediaLabel,
  thumbnailUrl,
} from "./job-display";

describe("customer job display", () => {
  it("names states in plain words and keeps review distinct from failure", () => {
    expect(jobStatus("SUCCEEDED")).toEqual({ label: "Ready", tone: "success" });
    expect(jobStatus("MANUAL_REVIEW").label).toBe("Needs review");
    expect(jobStatus("MANUAL_REVIEW").tone).not.toBe(jobStatus("FAILED").tone);
    expect(jobStatus("NEW_STATE").label).toBe("New state");
    expect(mediaLabel("VOICE", "transcription")).toBe("Transcript");
  });

  it("shows chosen settings without identifiers or nested request data", () => {
    expect(
      jobSettings({
        prompt: "private",
        aspectRatio: "9:16",
        durationSeconds: 5,
        generateAudio: true,
        workflow: "FIRST_LAST_FRAME",
        referenceAssetIds: ["a"],
        sourceDraftJobId: "job",
        nested: { secret: 1 },
      }),
    ).toEqual([
      { label: "Aspect ratio", value: "9:16" },
      { label: "Duration", value: "5 seconds" },
      { label: "Sound", value: "On" },
      { label: "Workflow", value: "First last frame" },
    ]);
  });

  it("formats times in Oman", () => {
    expect(formatDateTime("2026-12-30T21:30:00Z")).toBe("31 Dec 2026, 01:30");
  });

  it("never falls back to an original file in lists", () => {
    expect(thumbnailUrl({ id: "a", variants: [] })).toBeNull();
    expect(thumbnailUrl({ id: "a b", variants: [{ kind: "POSTER" }] })).toBe(
      "/api/assets/a%20b/variant/poster",
    );
  });
});
