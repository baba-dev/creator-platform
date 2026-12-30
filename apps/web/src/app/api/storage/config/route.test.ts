import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  trusted: vi.fn(),
  membership: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@aiwa/db", () => ({
  db: {
    membership: { findUnique: mocks.membership },
    organization: { update: mocks.update },
  },
}));
vi.mock("@/lib/request-auth", () => ({ getRequestSession: mocks.session }));
vi.mock("@/lib/request-security", () => ({
  hasTrustedMutationOrigin: mocks.trusted,
}));

import { DELETE, POST } from "./route";

const url = "https://creator.example/api/storage/config";
const post = () =>
  POST(
    new Request(url, {
      method: "POST",
      body: JSON.stringify({ organizationId: "org", provider: "LOCAL" }),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "owner" } });
  mocks.membership.mockResolvedValue({ role: "ORGANIZATION_OWNER" });
});

describe("workspace storage configuration", () => {
  it("rejects changes sent from another site", async () => {
    mocks.trusted.mockReturnValue(false);
    expect((await post()).status).toBe(403);
    const removed = await DELETE(
      new Request(`${url}?organizationId=org&provider=GOOGLE_DRIVE`, {
        method: "DELETE",
      }),
    );
    expect(removed.status).toBe(403);
    expect(mocks.membership).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("lets the owner switch storage from the app", async () => {
    mocks.trusted.mockReturnValue(true);
    expect((await post()).status).toBe(200);
    expect(mocks.update).toHaveBeenCalledOnce();
  });
});
