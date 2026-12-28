import { describe, expect, it, vi } from "vitest";

vi.mock("@aiwa/db", () => ({ db: {} }));
import { transcriptionUpload } from "../src/transcription";

// Groq identifies the container by extension and accepts only these.
const ACCEPTED = /\.(flac|mp3|mp4|mpeg|mpga|m4a|ogg|wav|webm)$/;

describe("transcription upload names", () => {
  it.each([
    ["audio/mpeg", "a1.mp3"],
    ["audio/wav", "a1.wav"],
    ["audio/ogg", "a1.ogg"],
    ["video/mp4", "a1.mp4"],
    ["video/webm", "a1.webm"],
  ])("names a generated %s asset, which has no filename", (mimeType, name) => {
    const upload = transcriptionUpload({
      id: "a1",
      mimeType,
      originalFilename: null,
    });
    expect(upload).toEqual({ filename: name, mimeType });
    expect(upload.filename).toMatch(ACCEPTED);
  });

  it("sends QuickTime uploads as MP4, the same container family", () => {
    expect(
      transcriptionUpload({
        id: "a1",
        mimeType: "video/quicktime",
        originalFilename: "Interview.MOV",
      }),
    ).toEqual({ filename: "a1.mp4", mimeType: "video/mp4" });
  });

  it("keeps an uploaded name that Groq accepts", () => {
    expect(
      transcriptionUpload({
        id: "a1",
        mimeType: "audio/mpeg",
        originalFilename: "voice.mp3",
      }).filename,
    ).toBe("voice.mp3");
  });
});
