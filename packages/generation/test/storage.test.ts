import { createAssetObjectKey, LocalAssetStorage } from "@aiwa/assets/storage";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import {
  downloadImage,
  downloadVideo,
  isTrustedImageHostname,
  normalizeImageToPng,
  readStoredAsset,
  readStoredAssetRange,
  readStoredImage,
  referenceImageDataUri,
  storagePath,
  storeAudio,
  storeImage,
  storeVideo,
  storedAssetSize,
  validateAudioBytes,
  validateMp3Bytes,
  validateReferenceImage,
  validateJpegImage,
} from "../src/storage";

afterEach(() => vi.unstubAllEnvs());
describe("private image storage", () => {
  it("normalizes Seedream 4.5 JPEG output to the reserved PNG format", async () => {
    const jpeg = await sharp({
      create: { width: 3, height: 2, channels: 3, background: "#cd1234" },
    })
      .jpeg()
      .toBuffer();
    const png = await normalizeImageToPng(jpeg);
    expect(await validateJpegImage(jpeg)).toEqual(jpeg);
    expect((await sharp(png).metadata()).format).toBe("png");
    expect((await sharp(png).metadata()).width).toBe(3);
    expect(await normalizeImageToPng(png)).toEqual(png);
  });

  it("rejects non-image and truncated JPEG responses", async () => {
    await expect(
      normalizeImageToPng(Buffer.from("<html>error</html>")),
    ).rejects.toMatchObject({ code: "IMAGE_OUTPUT_INVALID_PNG" });
    await expect(
      normalizeImageToPng(Buffer.from([0xff, 0xd8, 0xff, 0x00])),
    ).rejects.toMatchObject({ code: "IMAGE_OUTPUT_INVALID_PNG" });
  });

  it("accepts only explicit BytePlus image storage service domains", () => {
    expect(
      isTrustedImageHostname(
        "ark-acg-ap-southeast-1.tos-ap-southeast-1.volces.com",
      ),
    ).toBe(true);
    expect(
      isTrustedImageHostname(
        "ark-content-generation-v2-ap-southeast-1.tos-ap-southeast-1.volces.com",
      ),
    ).toBe(true);
    expect(isTrustedImageHostname("tos-ap-southeast-1.volces.com")).toBe(false);
    expect(isTrustedImageHostname("cdn.bytepluscdn.com")).toBe(true);
    expect(isTrustedImageHostname("volces.com")).toBe(false);
    expect(
      isTrustedImageHostname("tos-ap-southeast-1.volces.com.evil.example"),
    ).toBe(false);
  });

  it.each(["../secret.png", "/etc/passwd", "job.png/../../secret", "job.svg"])(
    "rejects unsafe key %s",
    (key) => expect(() => storagePath(key)).toThrow(),
  );
  it.each([
    "http://cdn.bytepluscdn.com/a.png",
    "https://127.0.0.1/a.png",
    "https://cdn.bytepluscdn.com.evil.example/a.png",
    "https://user:pass@cdn.bytepluscdn.com/a.png",
    "https://cdn.bytepluscdn.com:8443/a.png",
  ])("rejects unsafe output URL %s", async (url) => {
    await expect(downloadImage(url)).rejects.toThrow("untrusted image host");
  });
  it("writes a durable object and checksum that can be read after success", async () => {
    const root = await mkdtemp(join(tmpdir(), "creator-storage-"));
    vi.stubEnv("ASSET_STORAGE_ROOT", root);
    try {
      const bytes = Buffer.from("image fixture");
      const result = await storeImage("job.png", bytes);
      expect(result.byteSize).toBe(BigInt(bytes.length));
      expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(await readStoredImage("job.png")).toEqual(bytes);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("validates, normalizes, stores, and rehydrates a private reference image", async () => {
    const root = await mkdtemp(join(tmpdir(), "creator-reference-storage-"));
    vi.stubEnv("ASSET_STORAGE_ROOT", root);
    try {
      const original = await sharp({
        create: {
          width: 640,
          height: 480,
          channels: 3,
          background: "#123456",
        },
      })
        .jpeg()
        .withMetadata({ orientation: 6 })
        .toBuffer();

      const validated = await validateReferenceImage(original);
      expect(validated.mimeType).toBe("image/jpeg");
      // EXIF orientation is applied before storage; persisted dimensions describe
      // the bytes the provider will actually receive.
      expect(validated.width).toBe(480);
      expect(validated.height).toBe(640);
      expect(validated.sha256).toMatch(/^[a-f0-9]{64}$/);

      const objectKey = createAssetObjectKey("org_test", validated.extension);
      await new LocalAssetStorage(root).put(objectKey, validated.bytes);
      const dataUri = await referenceImageDataUri({
        objectKey,
        mimeType: validated.mimeType,
        storageProvider: "LOCAL",
      });
      expect(dataUri).toMatch(/^data:image\/jpeg;base64,/);
      const bytes = Buffer.from(dataUri.split(",", 2)[1]!, "base64");
      expect((await sharp(bytes).metadata()).format).toBe("jpeg");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects unsupported or unsafe reference image payloads", async () => {
    await expect(
      validateReferenceImage(Buffer.from("<svg></svg>")),
    ).rejects.toMatchObject({ code: "IMAGE_OUTPUT_INVALID_PNG" });

    const tooWide = await sharp({
      create: {
        width: 1600,
        height: 50,
        channels: 3,
        background: "#ffffff",
      },
    })
      .png()
      .toBuffer();
    await expect(validateReferenceImage(tooWide)).rejects.toThrow("dimensions");
  });

  it.each([
    "http://cdn.bytepluscdn.com/a.mp4",
    "https://127.0.0.1/a.mp4",
    "https://cdn.bytepluscdn.com.evil.example/a.mp4",
  ])("rejects unsafe video output URL %s", async (url) => {
    await expect(downloadVideo(url)).rejects.toThrow("untrusted video host");
  });

  it("accepts WebM object keys for MediaKit-derived video assets", async () => {
    const root = await mkdtemp(join(tmpdir(), "creator-webm-storage-"));
    vi.stubEnv("ASSET_STORAGE_ROOT", root);
    try {
      const bytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x86, 0x81]);
      const result = await storeVideo(
        "tool-output.webm",
        bytes,
        undefined,
        undefined,
        "video/webm",
      );
      expect(result.byteSize).toBe(BigInt(bytes.length));
      expect(await readStoredAsset("tool-output.webm")).toEqual(bytes);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reads tenant-scoped exports and uploads by their opaque object key", async () => {
    const root = await mkdtemp(join(tmpdir(), "aiwa-storage-tenant-"));
    vi.stubEnv("ASSET_STORAGE_ROOT", root);
    const bytes = Buffer.from("exported-video-bytes");
    const objectKey = createAssetObjectKey("org_test", "mp4");
    try {
      await new LocalAssetStorage(root).put(objectKey, bytes);
      expect(await readStoredAsset(objectKey)).toEqual(bytes);
      expect(await storedAssetSize(objectKey)).toBe(bytes.length);
      expect(await readStoredAssetRange(objectKey, 0, 7)).toEqual(
        bytes.subarray(0, 8),
      );
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["../secret.mp4", "org/../../secret.mp4", "/etc/passwd", ""])(
    "never reads outside the storage root: %s",
    async (key) => {
      vi.stubEnv("ASSET_STORAGE_ROOT", tmpdir());
      try {
        await expect(readStoredAsset(key)).rejects.toThrow(
          "Invalid asset object key.",
        );
        await expect(storedAssetSize(key)).rejects.toThrow(
          "Invalid asset object key.",
        );
        await expect(readStoredAssetRange(key, 0, 1)).rejects.toThrow(
          "Invalid asset object key.",
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("writes and reads a private MP4 object", async () => {
    const root = await mkdtemp(join(tmpdir(), "creator-video-storage-"));
    vi.stubEnv("ASSET_STORAGE_ROOT", root);
    try {
      const bytes = Buffer.from("video fixture");
      const result = await storeVideo("job.mp4", bytes);
      expect(result.byteSize).toBe(BigInt(bytes.length));
      expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(await readStoredAsset("job.mp4")).toEqual(bytes);
      expect(await storedAssetSize("job.mp4")).toBe(bytes.length);
      expect(await readStoredAssetRange("job.mp4", 2, 6)).toEqual(
        bytes.subarray(2, 7),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 15000);

  it("validates valid MP3 frames", () => {
    // MPEG-1 Layer III, 128 kbps, 44.1 kHz: 417 bytes per frame.
    const frame = Buffer.concat([
      Buffer.from([0xff, 0xfb, 0x90, 0x64]),
      Buffer.alloc(413),
    ]);
    const validRaw = Buffer.concat([frame, frame]);
    expect(() => validateMp3Bytes(validRaw)).not.toThrow();

    // ID3v2 tag followed by MPEG sync
    const id3Header = Buffer.from([
      0x49,
      0x44,
      0x33, // "ID3"
      0x03,
      0x00, // version 2.3.0
      0x00, // flags
      0x00,
      0x00,
      0x00,
      0x04, // synchsafe size = 4 bytes
    ]);
    const id3Body = Buffer.alloc(4);
    const validWithId3 = Buffer.concat([id3Header, id3Body, frame, frame]);
    expect(() => validateMp3Bytes(validWithId3)).not.toThrow();
  });

  it("rejects empty or corrupt MP3 bytes", () => {
    expect(() => validateMp3Bytes(Buffer.alloc(0))).toThrow("empty");
    expect(() => validateMp3Bytes(Buffer.from("invalid-audio-data"))).toThrow(
      "MP3 validation",
    );
    expect(() => validateMp3Bytes(Buffer.from([0x00, 0x01, 0x02]))).toThrow(
      "MP3 validation",
    );
  });

  it("validates Seed Audio WAV, OGG, and raw PCM outputs by media type", () => {
    const wav = Buffer.concat([
      Buffer.from("RIFF"),
      Buffer.alloc(4),
      Buffer.from("WAVEfmt "),
      Buffer.alloc(16),
    ]);
    const ogg = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(32)]);
    const pcm = Buffer.from([0x00, 0x00, 0x01, 0x00]);

    expect(() => validateAudioBytes(wav, "audio/wav")).not.toThrow();
    expect(() => validateAudioBytes(ogg, "audio/ogg")).not.toThrow();
    expect(() => validateAudioBytes(pcm, "audio/L16")).not.toThrow();
    expect(() =>
      validateAudioBytes(Buffer.from("not-wave"), "audio/wav"),
    ).toThrow("WAV validation");
    expect(() =>
      validateAudioBytes(Buffer.from("not-ogg"), "audio/ogg"),
    ).toThrow("OGG validation");
  });

  it("allows an explicit larger storage ceiling for stitched long-form audio", () => {
    const wav = Buffer.concat([
      Buffer.from("RIFF"),
      Buffer.alloc(4),
      Buffer.from("WAVEfmt "),
      Buffer.alloc(64),
    ]);
    expect(() => validateAudioBytes(wav, "audio/wav", 16)).toThrow(
      "storage size limit",
    );
    expect(() => validateAudioBytes(wav, "audio/wav", 256)).not.toThrow();
  });

  it("stores non-MP3 Seed Audio without relabeling it as MPEG", async () => {
    const root = await mkdtemp(join(tmpdir(), "creator-wav-storage-"));
    vi.stubEnv("ASSET_STORAGE_ROOT", root);
    try {
      const wav = Buffer.concat([
        Buffer.from("RIFF"),
        Buffer.alloc(4),
        Buffer.from("WAVEfmt "),
        Buffer.alloc(16),
      ]);
      const result = await storeAudio(
        "job.wav",
        wav,
        undefined,
        undefined,
        "audio/wav",
      );
      expect(result.byteSize).toBe(BigInt(wav.length));
      expect(await readStoredAsset("job.wav")).toEqual(wav);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("writes and reads a private MP3 audio object", async () => {
    const root = await mkdtemp(join(tmpdir(), "creator-audio-storage-"));
    vi.stubEnv("ASSET_STORAGE_ROOT", root);
    try {
      const frame = Buffer.concat([
        Buffer.from([0xff, 0xfb, 0x90, 0x64]),
        Buffer.alloc(413),
      ]);
      const validMp3 = Buffer.concat([frame, frame]);
      const result = await storeAudio("job.mp3", validMp3);
      expect(result.byteSize).toBe(BigInt(validMp3.length));
      expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(await readStoredAsset("job.mp3")).toEqual(validMp3);
      expect(await storedAssetSize("job.mp3")).toBe(validMp3.length);
      expect(await readStoredAssetRange("job.mp3", 0, 3)).toEqual(
        validMp3.subarray(0, 4),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
