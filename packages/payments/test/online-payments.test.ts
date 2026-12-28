import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaymobConfig, VerifiedPaymobTransaction } from "../src/paymob";

const { transaction, grant } = vi.hoisted(() => ({
  transaction: vi.fn(),
  grant: vi.fn(),
}));

vi.mock("@aiwa/db", () => ({
  db: { $transaction: transaction },
  Prisma: { TransactionIsolationLevel: { ReadCommitted: "ReadCommitted" } },
}));
vi.mock("@aiwa/credits", () => ({ grantCredits: grant }));

import { settleOnlinePayment } from "../src/online-payments";

const config: PaymobConfig = {
  mode: "live",
  secretKey: "sk_live_example",
  publicKey: "pk_live_example",
  hmacSecret: "fixture-secret",
  integrationIds: [123],
  appOrigin: "https://example.com",
};

const paid: VerifiedPaymobTransaction = {
  orderId: "456",
  transactionId: "987",
  amountBaisa: 5000n,
  currency: "OMR",
  integrationId: "123",
  outcome: "PAID",
  signature: "fixture-paid",
};

function fixture(mode: "test" | "live" = "live") {
  const payment = {
    id: "payment-1",
    organizationId: "org-1",
    mode,
    amountBaisa: 5000n,
    currency: "OMR",
    integrationIds: ["123"],
    status: "PENDING",
    paidAt: null as Date | null,
    providerTransactionId: null as string | null,
    ledgerEntryId: null as string | null,
    creditsGranted: 0n,
  };
  const signatures = new Set<string>();
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    ledgerEntry: { findFirst: vi.fn().mockResolvedValue(null) },
    onlinePayment: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn(async () => ({ ...payment })),
      update: vi.fn(async ({ data }: { data: Partial<typeof payment> }) => {
        Object.assign(payment, data);
        return { ...payment };
      }),
    },
    onlinePaymentEvent: {
      findUnique: vi.fn(async ({ where }: { where: { signature: string } }) =>
        signatures.has(where.signature) ? { id: "event-1" } : null,
      ),
      create: vi.fn(async ({ data }: { data: { signature: string } }) => {
        signatures.add(data.signature);
        return { id: "event-1" };
      }),
    },
    wallet: {
      upsert: vi.fn().mockResolvedValue({ id: "wallet-1" }),
    },
    auditEvent: {
      create: vi.fn().mockResolvedValue({ id: "audit-1" }),
    },
  };
  transaction.mockImplementation(
    (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  );
  return { payment, tx };
}

describe("online payment settlement", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    grant.mockResolvedValue({ id: "ledger-1" });
  });

  it("settles a live payment once despite duplicate and delayed callbacks", async () => {
    const { payment, tx } = fixture();
    expect(
      await settleOnlinePayment(config, {
        ...paid,
        outcome: "PENDING",
        signature: "fixture-pending",
      }),
    ).toBe("recorded");
    expect(grant).not.toHaveBeenCalled();
    expect(await settleOnlinePayment(config, paid)).toBe("settled");
    expect(await settleOnlinePayment(config, paid)).toBe("duplicate");
    expect(
      await settleOnlinePayment(config, {
        ...paid,
        outcome: "FAILED",
        signature: "fixture-late-failure",
      }),
    ).toBe("recorded");
    expect(payment.status).toBe("PAID");
    expect(payment.creditsGranted).toBe(5000n);
    expect(grant).toHaveBeenCalledTimes(1);
    expect(grant).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        walletId: "wallet-1",
        amountCredits: 5000n,
        idempotencyKey: "paymob:grant:payment-1",
        referenceType: "ONLINE_PAYMENT",
      }),
    );
  });

  it("never creates a wallet or grant for a test payment", async () => {
    const { payment, tx } = fixture("test");
    expect(await settleOnlinePayment({ ...config, mode: "test" }, paid)).toBe(
      "settled",
    );
    expect(payment.status).toBe("TEST_PAID");
    expect(payment.creditsGranted).toBe(0n);
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
  });

  it.each(["onlinePayment", "ledgerEntry"] as const)(
    "quarantines a conflicting %s without granting",
    async (table) => {
      const { tx, payment } = fixture();
      tx[table].findFirst.mockResolvedValueOnce({ id: "conflict" });
      expect(await settleOnlinePayment(config, paid)).toBe("review");
      expect(payment.status).toBe("REVIEW");
      expect(grant).not.toHaveBeenCalled();
    },
  );

  it("rejects cross-mode settlement", async () => {
    const { tx } = fixture("test");
    expect(await settleOnlinePayment(config, paid)).toBe("unmatched");
    expect(tx.onlinePaymentEvent.create).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
  });

  it.each([
    { amountBaisa: 4999n },
    { currency: "USD" },
    { integrationId: "999" },
    { outcome: "REVIEW" as const },
  ])("quarantines a mismatched or unsupported callback: %o", async (change) => {
    const { payment } = fixture();
    expect(
      await settleOnlinePayment(config, {
        ...paid,
        ...change,
        signature: "fixture-review",
      }),
    ).toBe("review");
    expect(payment.status).toBe("REVIEW");
    expect(await settleOnlinePayment(config, paid)).toBe("recorded");
    expect(grant).not.toHaveBeenCalled();
  });

  it("flags a second successful provider transaction without double-granting", async () => {
    const { payment } = fixture();
    expect(await settleOnlinePayment(config, paid)).toBe("settled");
    expect(
      await settleOnlinePayment(config, {
        ...paid,
        transactionId: "988",
        signature: "fixture-second-transaction",
      }),
    ).toBe("review");
    expect(payment.status).toBe("REVIEW");
    expect(payment.creditsGranted).toBe(5000n);
    expect(grant).toHaveBeenCalledTimes(1);
  });
});

it.each(["EXPIRED", "FAILED"])(
  "accepts a late confirmed charge after %s only once",
  async (status) => {
    const { payment } = fixture();
    payment.status = status;
    grant.mockResolvedValue({ id: "ledger-late" });
    expect(await settleOnlinePayment(config, paid)).toBe("settled");
    expect(await settleOnlinePayment(config, paid)).toBe("duplicate");
    expect(payment.status).toBe("PAID");
  },
);
