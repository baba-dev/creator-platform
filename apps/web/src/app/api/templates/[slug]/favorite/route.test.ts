import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  trusted: vi.fn(),
  upsert: vi.fn(),
}));
vi.mock("@aiwa/db", () => ({
  db: {
    membership: { findUnique: vi.fn().mockResolvedValue({ id: "member" }) },
    generationTemplate: {
      findFirst: vi.fn().mockResolvedValue({ id: "template" }),
    },
    templateFavorite: { upsert: mocks.upsert },
  },
}));
vi.mock("@/lib/request-auth", () => ({ getRequestSession: mocks.session }));
vi.mock("@/lib/request-security", () => ({
  hasTrustedMutationOrigin: mocks.trusted,
}));

import { POST } from "./route";

const post = () =>
  POST(
    new Request("https://creator.example/api/templates/one/favorite", {
      method: "POST",
      body: JSON.stringify({ organizationId: "org" }),
    }),
    { params: Promise.resolve({ slug: "one" }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "user" } });
});

describe("template favourites", () => {
  it("accepts changes only from the app's own origin", async () => {
    mocks.trusted.mockReturnValue(false);
    expect((await post())?.status).toBe(403);
    expect(mocks.upsert).not.toHaveBeenCalled();
    mocks.trusted.mockReturnValue(true);
    expect((await post())?.status).toBe(200);
    expect(mocks.upsert).toHaveBeenCalledOnce();
  });
});
