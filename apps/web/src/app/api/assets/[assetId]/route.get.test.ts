import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssetObjectKey, LocalAssetStorage } from "@aiwa/assets/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock("@aiwa/db", () => ({
  db: { asset: { findFirst: mocks.findFirst } },
}));
vi.mock("@aiwa/generation", () => ({
  requireMembership: vi.fn().mockResolvedValue({ role: "OWNER" }),
}));
vi.mock("@/lib/request-auth", () => ({
  getRequestSession: vi.fn().mockResolvedValue({ user: { id: "user" } }),
}));
vi.mock("@/lib/request-security", () => ({
  hasTrustedMutationOrigin: vi.fn(),
}));
vi.mock("@/lib/safe-error", () => ({ safeErrorMessage: String }));
vi.mock("@/lib/asset-api", () => ({ requireAssetMembership: vi.fn() }));
vi.mock("@/lib/asset-preview-status", () => ({
  loadAssetPreviewStatuses: vi.fn(),
}));

import { GET } from "./route";

const bytes = Buffer.from("exported-video-bytes");
let root: string;

function get(query = "", headers: Record<string, string> = {}) {
  return GET(
    new Request(`https://creator.example/api/assets/a${query}`, { headers }),
    { params: Promise.resolve({ assetId: "a" }) },
  );
}

function storedAsset(objectKey: string) {
  mocks.findFirst.mockResolvedValue({
    id: "a",
    organizationId: "org_test",
    purpose: "GENERAL",
    storageProvider: "LOCAL",
    mimeType: "video/mp4",
    byteSize: BigInt(bytes.length),
    objectKey,
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aiwa-asset-route-"));
  vi.stubEnv("ASSET_STORAGE_ROOT", root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe("asset delivery", () => {
  it.each([
    ["a generated file", "job.mp4"],
    ["an export or upload", createAssetObjectKey("org_test", "mp4")],
  ])("plays and downloads %s", async (_label, objectKey) => {
    await new LocalAssetStorage(root).put(objectKey, bytes);
    storedAsset(objectKey);

    const download = await get("?download=1");
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain("attachment");
    expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);

    const playback = await get("", { range: "bytes=0-7" });
    expect(playback.status).toBe(206);
    expect(playback.headers.get("content-range")).toBe(
      `bytes 0-7/${bytes.length}`,
    );
    expect(Buffer.from(await playback.arrayBuffer())).toEqual(
      bytes.subarray(0, 8),
    );
  });

  it("logs why a file is unavailable without exposing its path", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const objectKey = createAssetObjectKey("org_test", "mp4");
    storedAsset(objectKey);

    expect((await get()).status).toBe(503);
    expect(log).toHaveBeenCalledOnce();
    const line = JSON.stringify(log.mock.calls[0]);
    expect(line).toContain("ENOENT");
    expect(line).not.toContain(objectKey);
  });
});
