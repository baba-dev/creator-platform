import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  asset: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@aiwa/db", () => {
  const db = {
    asset: {
      findFirst: vi.fn().mockResolvedValue({ id: "a", purpose: "GENERAL" }),
      findUniqueOrThrow: mocks.asset,
      update: vi.fn(),
    },
    assetFavorite: { upsert: vi.fn(), deleteMany: vi.fn() },
    auditEvent: { create: mocks.audit },
  };
  return {
    db: {
      ...db,
      $transaction: (run: (tx: typeof db) => unknown) => run(db),
    },
  };
});
vi.mock("@/lib/request-auth", () => ({
  getRequestSession: vi.fn().mockResolvedValue({ user: { id: "user" } }),
}));
vi.mock("@/lib/request-security", () => ({
  hasTrustedMutationOrigin: () => true,
}));
vi.mock("@/lib/asset-api", () => ({
  requireAssetMembership: vi.fn().mockResolvedValue({ role: "OWNER" }),
}));
vi.mock("@/lib/asset-preview-status", () => ({
  loadAssetPreviewStatuses: vi
    .fn()
    .mockResolvedValue(new Map([["a", [{ kind: "THUMBNAIL" }]]])),
}));

vi.mock("@/lib/safe-error", () => ({ safeErrorMessage: String }));

import { PATCH } from "./route";

beforeEach(() => {
  mocks.asset.mockResolvedValue({
    id: "a",
    name: "Bottle",
    byteSize: 10n,
    objectKey: "private-key",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    deletedAt: null,
    purgeAfter: null,
    variants: [{ id: "v", kind: "THUMBNAIL" }],
    favorites: [{ userId: "user" }],
    tagAssignments: [],
  });
});

describe("asset updates", () => {
  it("returns everything the library needs to redraw the asset", async () => {
    const response = await PATCH(
      new Request("https://creator.example/api/assets/a", {
        method: "PATCH",
        body: JSON.stringify({ organizationId: "org", favorite: true }),
      }),
      { params: Promise.resolve({ assetId: "a" }) },
    );
    expect(response.status).toBe(200);
    const { asset } = (await response.json()) as {
      asset: Record<string, unknown>;
    };
    expect(asset).toMatchObject({
      favorite: true,
      tags: [],
      variants: [{ id: "v", kind: "THUMBNAIL" }],
      previews: [{ kind: "THUMBNAIL" }],
    });
    expect(asset).not.toHaveProperty("objectKey");
    expect(
      mocks.asset.mock.calls[0]?.[0].include.variants.select,
    ).toMatchObject({ id: true, kind: true });
  });
});
