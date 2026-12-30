import { compareSettlement } from "../src/settlement";
import { ownerRecords } from "../src/billing-records";
import { randomInt, randomUUID } from "node:crypto";
import { dispatchBillingMail } from "@aiwa/mail";
import { processMailMessage } from "@aiwa/mail/transport";
import {
  billingAction,
  billingQueue,
  billingHistory,
  downloadReceipt,
} from "../src/billing-desk";
import { reserveCreditsForJob } from "@aiwa/credits";
import {
  recordPayment,
  confirmPayment,
  reversePayment,
  recordManualRepayment,
} from "../src";
import { db } from "@aiwa/db";
import { it, expect, vi } from "vitest";
import {
  previewAdjustment,
  managePaymentCase,
  type Operation,
} from "../src/payment-cases";
import { canSubmit } from "../src/return-gateway";
import { processCharge, remind } from "../src/return-worker";
import { settleOnlinePayment } from "../src/online-payments";
import { financeRows } from "../src/finance";
import { ownerAdjustments } from "../src/customer-billing";
import { readPaymobConfig } from "../src/paymob";

it("uses the original grant snapshot and cumulative integer rounding", () => {
  expect(
    [0n, 1n, 2n].map((offset) => previewAdjustment(3n, 10n, offset, 1n)),
  ).toEqual([3n, 3n, 4n]);
  expect(previewAdjustment(10000n, 0n, 0n, 10000n)).toBe(0n);
  expect(() => previewAdjustment(10000n, 10000n, 6500n, 3501n)).toThrow();
  expect(() => previewAdjustment(10000n, 10000n, 0n, 0n)).toThrow();
});
it("keeps live returns, voids and OmanNet behind independent gates", () => {
  const flags = {
    PAYMOB_REFUNDS_ENABLED: "true",
    PAYMOB_VOIDS_ENABLED: "true",
  } as NodeJS.ProcessEnv;
  expect(canSubmit("live", "Card", "REFUND", flags)).toBe(false);
  expect(canSubmit("test", "Card", "REFUND", flags)).toBe(true);
  expect(canSubmit("test", "OmanNet", "REFUND", flags)).toBe(false);
  expect(
    canSubmit("test", "OmanNet", "VOID", {
      ...flags,
      PAYMOB_OMANNET_REFUNDS_ENABLED: "true",
    }),
  ).toBe(false);
});

const integration = it.runIf(
  process.env.GENERATION_INTEGRATION_TEST === "true" &&
    process.env.APP_ENV !== "production",
);
async function fixture(
  run: (args: Awaited<ReturnType<typeof setup>>) => Promise<void>,
  mode: "live" | "test" = "live",
  delayed = false,
  omanNet = false,
) {
  const mark = randomUUID();
  try {
    await run(await setup(mark, mode, delayed, omanNet));
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    const org = await db.organization.findUnique({ where: { slug: mark } });
    if (org) {
      const organizationId = org.id;
      const payment = { organizationId };
      const charge = { payment };
      await db.$transaction([
        db.billingDelivery.deleteMany({
          where: { record: { organizationId } },
        }),
        db.billingRender.deleteMany({ where: { record: { organizationId } } }),
        db.billingRecord.deleteMany({ where: { organizationId } }),
        db.membership.deleteMany({ where: { organizationId } }),
        db.paymentCaseEvent.deleteMany({ where: { case: { charge } } }),
        db.paymentCase.deleteMany({ where: { charge } }),
        db.paymentCharge.deleteMany({ where: { payment } }),
        db.onlinePaymentEvent.deleteMany({ where: { payment } }),
        db.manualPayment.deleteMany({ where: { organizationId } }),
        db.onlinePayment.deleteMany({ where: { organizationId } }),
        db.mailMessage.deleteMany({
          where: {
            OR: [
              { organizationId },
              { recipient: { endsWith: mark + "@example.org" } },
            ],
          },
        }),
        db.ledgerEntry.deleteMany({
          where: { wallet: { organizationId }, reversalOfId: { not: null } },
        }),
        db.ledgerEntry.deleteMany({ where: { wallet: { organizationId } } }),
        db.wallet.deleteMany({ where: { organizationId } }),
        db.auditEvent.deleteMany({ where: { organizationId } }),
        db.organization.delete({ where: { id: organizationId } }),
      ]);
    }
    await db.user.deleteMany({
      where: { email: { endsWith: mark + "@example.org" } },
    });
  }
}
async function setup(
  mark: string,
  mode: "live" | "test",
  delayed = false,
  omanNet = false,
) {
  for (const [name, value] of Object.entries({
    PAYMOB_ENABLED: "true",
    PAYMOB_MODE: mode,
    APP_ENV: mode === "live" ? "production" : "staging",
    PAYMOB_LIVE_ENABLED: "true",
    PAYMOB_LIVE_AUDIENCE: "all",
    PAYMOB_LIVE_PILOT_ORGANIZATIONS: "",
    PAYMOB_LIVE_CAPABILITIES: "card,card-refund,card-void",
    PAYMOB_OMR_BAISA_CONFIRMED: "true",
    PAYMOB_CARD_INTEGRATION_ID: "11",
    PAYMOB_OMANNET_INTEGRATION_ID: omanNet ? "22" : "",
    PAYMOB_PUBLIC_KEY: "pk_" + mode + "_fixture",
    PAYMOB_SECRET_KEY: "sk_" + mode + "_fixture",
    PAYMOB_HMAC_SECRET: "fixture",
    PAYMOB_API_KEY: "fixture",
    PAYMOB_INQUIRY_OWNER_ID: "1234",
    PAYMOB_INQUIRY_ENABLED: "true",
    APP_URL: "https://example.org",
    PAYMOB_REFUNDS_ENABLED: "true",
    PAYMOB_LIVE_RETURNS_ENABLED: "true",
    PAYMOB_VOIDS_ENABLED: "true",
  }))
    vi.stubEnv(name, value);
  const [a, b] = await Promise.all(
    ["first", "second"].map((name) =>
      db.user.create({
        data: {
          name,
          email: name + mark + "@example.org",
          platformRole: "FINANCE_ADMIN",
          twoFactorEnabled: true,
          emailVerified: true,
        },
      }),
    ),
  );
  if (!a || !b) throw Error("setup");
  const org = await db.organization.create({
    data: { slug: mark, name: "Test", ownerUserId: a.id },
  });
  const n = randomInt(10000000, 999999999999),
    transactionId = String(n + 1);
  const p = await db.onlinePayment.create({
    data: {
      mode,
      organizationId: org.id,
      createdById: a.id,
      idempotencyKey: mark,
      integrationIds: [omanNet ? "22" : "11"],
      omanNetId: omanNet ? "22" : null,
      amountBaisa: 10000n,
      providerOrderId: String(n),
      status: "PENDING",
    },
  });
  const original = {
    amountBaisa: 10000n,
    currency: "OMR",
    signature: mark,
    orderId: String(n),
    transactionId,
    integrationId: omanNet ? "22" : "11",
    outcome: "PAID" as const,
  };
  const config = readPaymobConfig()!;
  if (delayed)
    await settleOnlinePayment(config, {
      ...original,
      signature: randomUUID(),
      outcome: "PENDING",
    });
  await settleOnlinePayment(config, original);
  const sale = {
    id: n + 1,
    order: { id: n, merchant_order_id: p.id },
    amount_cents: 10000,
    owner: 1234,
    currency: "OMR",
    integration_id: omanNet ? 22 : 11,
    is_live: mode === "live",
    is_settled: true,
    success: true,
    is_standalone_payment: true,
    is_refunded: false,
    is_voided: false,
    is_refund: false,
    is_void: false,
    is_auth: false,
    is_capture: false,
    is_cashout: false,
    is_internal_refund: false,
    has_parent_transaction: false,
    pending: false,
    error_occured: false,
    refunded_amount_cents: 0,
  };
  const state = { timeout: false, writes: 0, decline: false };
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("auth/tokens")) return Response.json({ token: "token" });
    if (url.endsWith("transactions/" + sale.id)) return Response.json(sale);
    if (url.endsWith("transactions/" + (n + 8)))
      return Response.json({
        ...sale,
        id: n + 8,
        created_at: new Date().toISOString(),
        parent_transaction: sale.id,
        has_parent_transaction: true,
        is_refund: true,
        amount_cents: 2500,
      });
    if (!url.includes("void_refund")) throw Error("unexpected");
    state.writes++;
    const request = JSON.parse(String(init.body));
    if (state.timeout) throw Error("timed out after dispatch");
    return Response.json({
      ...sale,
      id: n + 7 + state.writes,
      success: !state.decline,
      amount_cents: request.amount_cents ? Number(request.amount_cents) : 10000,
      parent_transaction: sale.id,
      has_parent_transaction: true,
      is_refund: !!request.amount_cents,
      is_void: !request.amount_cents,
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const base = { paymentId: p.id, actorId: a.id, transactionId };
  async function check() {
    await managePaymentCase({ ...base, action: "CHECK", key: randomUUID() });
    const c = await db.paymentCharge.findUniqueOrThrow({
      where: {
        mode_transactionId: { mode, transactionId: base.transactionId },
      },
    });
    await processCharge(c.id);
    return c.id;
  }
  const id = await check();
  const get = (caseId: string) =>
    db.paymentCase.findUniqueOrThrow({ where: { id: caseId } });
  const open = (
    amount: string,
    kind: "DISPUTE" | "EXTERNAL" | "REFUND" | "VOID" = "REFUND",
  ) =>
    managePaymentCase({
      ...base,
      action: "OPEN",
      key: randomUUID(),
      amount,
      kind,
      basis:
        kind === "DISPUTE" || kind === "EXTERNAL"
          ? "PROVIDER_RECORD"
          : base.transactionId !== transactionId
            ? "DUPLICATE"
            : "WRITTEN_AGREEMENT",
      reference: randomUUID(),
      deadline: new Date().toISOString(),
      fee: "45",
    }).then((id) => get(id!));
  const action = (
    row: Awaited<ReturnType<typeof get>>,
    action: Exclude<Operation["action"], "OPEN">,
    actorId = b.id,
    key = randomUUID(),
  ) =>
    managePaymentCase({
      ...base,
      caseId: row.id,
      action,
      actorId,
      version: row.version,
      key,
      evidence: "portal-proof",
      deadline: action === "REOPEN" ? new Date().toISOString() : undefined,
    }).then(() => get(row.id));
  const balance = async () =>
    (await db.wallet.findUnique({ where: { organizationId: org.id } }))
      ?.balanceCache ?? 0n;
  return {
    a,
    b,
    org,
    p,
    sale,
    id,
    state,
    base,
    open,
    action,
    get,
    balance,
    fetcher,
    original,
    config,
    check,
  };
}
integration(
  "serializes approvals, survives a lost response and applies partial returns once",
  () =>
    fixture(async (f) => {
      const row = await f.open("2500");
      await expect(f.action(row, "APPROVE", f.a.id)).rejects.toThrow();
      const key = randomUUID();
      const pair = await Promise.all([
        f.action(row, "APPROVE", f.b.id, key),
        f.action(row, "APPROVE", f.b.id, key),
      ]);
      expect(pair[0]?.heldCredits).toBe(2500n);
      expect(await f.balance()).toBe(7500n);
      await expect(f.open("2000")).rejects.toThrow();
      f.state.timeout = true;
      await Promise.all([processCharge(f.id), processCharge(f.id)]);
      expect((await f.get(row.id)).state).toBe("UNKNOWN");
      await processCharge(f.id);
      expect(f.state.writes).toBe(1);
      f.sale.refunded_amount_cents = 2500;
      f.sale.is_refunded = true;
      await db.paymentCase.update({
        where: { id: row.id },
        data: { nextCheck: new Date(0) },
      });
      await processCharge(f.id);
      expect((await f.get(row.id)).state).toBe("CONFLICT");
      expect(await f.balance()).toBe(7500n);
      // The cumulative total matches, but only the independently verified
      // operation ID can resolve a lost response.
      await managePaymentCase({
        ...f.base,
        key: randomUUID(),
        caseId: row.id,
        version: (await f.get(row.id)).version,
        action: "MATCH",
        evidence: String(f.sale.id + 7),
      });
      await processCharge(f.id);
      expect(await f.get(row.id)).toMatchObject({
        state: "CONFIRMED",
        recoveredCredits: 2500n,
        heldCredits: 0n,
      });
      expect(await f.balance()).toBe(7500n);
      expect((await financeRows({ id: f.p.id }, 1))[0]?.issues).toBe("");
      await expect(f.open("7501")).rejects.toThrow();
      f.sale.refunded_amount_cents = 3500;
      await f.check();
      const outside = await f.open("1000", "EXTERNAL");
      await f.action(outside, "APPROVE");
      expect(await f.balance()).toBe(6500n);
      expect(f.state.writes).toBe(1);
      expect(await ownerAdjustments(f.org.id, f.b.id, [f.p.id])).toEqual([]);
      expect(await ownerAdjustments(f.org.id, f.a.id, [f.p.id])).toHaveLength(
        2,
      );
      expect((await financeRows({ id: f.p.id }, 1))[0]?.issues).toBe("");
    }),
  30000,
);
integration(
  "a loss and subsequent appeal restore only credits actually recovered",
  () =>
    fixture(async (f) => {
      billingOn();
      await db.wallet.update({
        where: { organizationId: f.org.id },
        data: { balanceCache: 1200n },
      });
      const blocked = await f.open("2000");
      await expect(f.action(blocked, "APPROVE")).rejects.toThrow();
      await f.action(blocked, "CANCEL");
      const dispute = await f.action(
        await f.open("2000", "DISPUTE"),
        "APPROVE",
      );
      expect(await f.balance()).toBe(0n);
      const lost = await f.action(
        await f.action(dispute, "SUBMIT_EVIDENCE"),
        "LOST",
      );
      expect(lost).toMatchObject({ shortfall: 800n, recoveredCredits: 1200n });
      const reopened = await f.action(lost, "REOPEN");
      const won = await f.action(reopened, "WON");
      expect(won.appliedBaisa).toBe(0n);
      expect(
        await db.billingRecord.findMany({ where: { paymentId: f.p.id } }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "LOSS", creditChange: -1200n }),
          expect.objectContaining({ kind: "RECOVERY", creditChange: 1200n }),
        ]),
      );
      expect(await f.balance()).toBe(1200n);
      await expect(f.action(reopened, "WON")).rejects.toThrow();
      expect((await financeRows({ id: f.p.id }, 1))[0]?.issues).toBe("");
      expect(f.state.writes).toBe(0);
    }),
  30000,
);
integration(
  "a duplicate charge has no wallet effect and cannot debit the original grant",
  () =>
    fixture(async (f) => {
      billingOn();
      f.sale.id += 1;
      f.base.transactionId = String(f.sale.id);
      expect(
        await settleOnlinePayment(f.config, {
          ...f.original,
          transactionId: f.base.transactionId,
          signature: randomUUID(),
        }),
      ).toBe("review");
      const clear = () =>
        managePaymentCase({
          ...f.base,
          transactionId: f.original.transactionId,
          action: "CLEAR_REVIEW",
          key: randomUUID(),
          evidence: "verified-record",
        });
      await expect(clear()).rejects.toThrow();
      const duplicate = await f.check();
      const row = await f.open("10000");
      expect(row.targetCredits).toBe(0n);
      await f.action(row, "APPROVE");
      await processCharge(duplicate);
      expect(f.state.writes).toBe(1);
      f.sale.refunded_amount_cents = 10000;
      f.sale.is_refunded = true;
      await processCharge(duplicate);
      expect((await f.get(row.id)).state).toBe("CONFIRMED");
      expect(await f.balance()).toBe(10000n);
      expect(
        await db.billingRecord.findFirstOrThrow({
          where: { paymentId: f.p.id, kind: "REFUND" },
        }),
      ).toMatchObject({ funded: false, creditChange: 0n });
      f.sale.id -= 1;
      f.sale.refunded_amount_cents = 0;
      f.sale.is_refunded = false;
      f.base.transactionId = f.original.transactionId;
      await f.check();
      await clear();
      expect((await financeRows({ id: f.p.id }, 1))[0]).toMatchObject({
        state: "PAID",
        issues: "",
      });
    }),
  30000,
);
integration(
  "test card void requires pre-settlement evidence and never credits a wallet",
  () =>
    fixture(async (f) => {
      await expect(f.open("10000", "VOID")).rejects.toThrow();
      f.sale.is_settled = false;
      await f.check();
      const row = await f.action(await f.open("10000", "VOID"), "APPROVE");
      await processCharge(f.id);
      f.sale.is_voided = true;
      await processCharge(f.id);
      expect((await f.get(row.id)).state).toBe("CONFIRMED");
      expect(f.state.writes).toBe(1);
      expect(await f.balance()).toBe(0n);
    }, "test"),
  30000,
);
integration(
  "fails closed on merchant mismatch and releases on a verified decline",
  () =>
    fixture(async (f) => {
      const row = await f.action(await f.open("2500"), "APPROVE");
      f.sale.owner = 42;
      await processCharge(f.id);
      expect(f.state.writes).toBe(0);
      expect(await f.balance()).toBe(7500n);
      f.sale.owner = 1234;
      await f.action(row, "CANCEL");
      expect(await f.balance()).toBe(10000n);
      await f.check();
      f.state.decline = true;
      const next = await f.action(await f.open("2500"), "APPROVE");
      await processCharge(f.id);
      await processCharge(f.id);
      expect((await f.get(next.id)).state).toBe("FAILED");
      expect(await f.balance()).toBe(10000n);
    }),
  30000,
);

integration(
  "job reservation and voluntary refund cannot both spend the same credits",
  () =>
    fixture(async (f) => {
      const wallet = await db.wallet.findUniqueOrThrow({
        where: { organizationId: f.org.id },
      });
      const request = await f.open("7000");
      const result = await Promise.allSettled([
        f.action(request, "APPROVE"),
        db.$transaction((tx) =>
          reserveCreditsForJob(tx, {
            walletId: wallet.id,
            amountCredits: 7000n,
            jobId: randomUUID(),
            idempotencyKey: randomUUID(),
          }),
        ),
      ]);
      expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await f.balance()).toBe(3000n);
    }),
  30000,
);

integration(
  "records a manual repayment once and never changes the balance or sends it to Paymob",
  () =>
    fixture(async (f) => {
      billingOn();
      const organizationId = f.org.id;
      const payment = await recordPayment({
        method: "CASH",
        organizationId,
        createdById: f.a.id,
        amountBaisa: 1000n,
        receivedAt: new Date(),
        idempotencyKey: randomUUID(),
      });
      const proof = {
        actorId: f.b.id,
        paymentId: payment.id,
        key: randomUUID(),
        reference: "cash-287",
      };
      await confirmPayment({
        organizationId,
        paymentId: payment.id,
        confirmedById: f.b.id,
        creditsPerBaisa: 1n,
        idempotencyKey: randomUUID(),
      });
      await expect(recordManualRepayment(proof)).rejects.toThrow();
      await reversePayment({
        organizationId,
        paymentId: payment.id,
        actorUserId: f.b.id,
        reason: "Manual repayment approved",
        idempotencyKey: randomUUID(),
      });
      await Promise.all([
        recordManualRepayment(proof),
        recordManualRepayment(proof),
      ]);
      const records = await db.billingRecord.findMany({
        where: { paymentId: payment.id },
      });
      expect(records.map((r) => r.kind).sort()).toEqual([
        "PURCHASE",
        "REPAID",
        "REVERSED",
      ]);
      expect(records.reduce((sum, r) => sum + r.creditChange, 0n)).toBe(0n);
      await dispatchBillingMail("https://example.org");
      const notices = await db.mailMessage.findMany({
        where: { organizationId },
      });
      expect(notices).toHaveLength(3);
      for (const m of notices) {
        expect(m.template).toMatch(/^billing\.v2\./);
        expect(m.textBody + m.htmlBody).not.toMatch(
          /cash-287|Manual repayment approved/,
        );
      }
      await expect(
        recordManualRepayment({ ...proof, reference: "cash-288" }),
      ).rejects.toThrow();
      expect(
        await db.auditEvent.count({
          where: { targetId: payment.id, action: "payment.repayment_recorded" },
        }),
      ).toBe(1);
      expect(await f.balance()).toBe(10000n);
      expect(f.state.writes).toBe(0);
    }),
  30000,
);

integration(
  "blocks a disputed refund overlap and releases the undisputed hold on withdrawal",
  () =>
    fixture(async (f) => {
      f.sale.refunded_amount_cents = 3000;
      f.sale.is_refunded = true;
      await f.check();
      await f.action(await f.open("3000", "EXTERNAL"), "APPROVE");
      await expect(f.open("10000", "DISPUTE")).rejects.toThrow();
      const d = await f.action(await f.open("7000", "DISPUTE"), "APPROVE");
      expect(await f.balance()).toBe(0n);
      await expect(f.open("1000")).rejects.toThrow();
      await f.action(d, "WITHDRAWN");
      expect(await f.balance()).toBe(7000n);
    }),
  30000,
);
integration(
  "escalates overdue evidence once, and keeps held credits separate from future deposits",
  () =>
    fixture(async (f) => {
      await db.wallet.update({
        where: { organizationId: f.org.id },
        data: { balanceCache: 200n },
      });
      const d = await f.action(await f.open("1000", "DISPUTE"), "APPROVE");
      await Promise.all([remind(), remind()]);
      expect(
        await db.mailMessage.count({
          where: { userId: f.a.id, template: "finance.deadline.v1" },
        }),
      ).toBe(1);
      await db.wallet.update({
        where: { organizationId: f.org.id },
        data: { balanceCache: 2000n },
      });
      const loss = await f.action(d, "LOST");
      expect(loss.shortfall).toBe(800n);
      expect(await f.balance()).toBe(2000n);
      expect((await f.action(loss, "WRITE_OFF")).writtenOff).toBe(800n);
      expect(await f.balance()).toBe(2000n);
    }),
  30000,
);

function billingOn() {
  vi.stubEnv("BILLING_RECORDS_ENABLED", "true");
  vi.stubEnv("BILLING_DOWNLOADS_ENABLED", "true");
  vi.stubEnv("BILLING_RENDER_ENABLED", "true");
  vi.stubEnv("BILLING_EMAIL_MODE", "live");
}
integration(
  "snapshots one live receipt, links external adjustments, gates downloads and queues a single notice per event",
  async () => {
    billingOn();
    await fixture(async (f) => {
      const organizationId = f.org.id;
      const scope = { channel: "online" as const, paymentId: f.p.id };
      const record = await db.billingRecord.findFirstOrThrow({ where: scope });
      await db.organization.update({
        where: { id: organizationId },
        data: { name: "Renamed" },
      });
      await Promise.all([
        settleOnlinePayment(f.config, f.original),
        settleOnlinePayment(f.config, {
          ...f.original,
          signature: randomUUID(),
        }),
      ]);
      for (const amount of [2500, 3500]) {
        f.sale.refunded_amount_cents = amount;
        f.sale.is_refunded = true;
        await f.check();
        await f.action(
          await f.open(amount === 2500 ? "2500" : "1000", "EXTERNAL"),
          "APPROVE",
        );
      }
      const docs = await db.billingRecord.findMany({ where: scope });
      expect(docs).toHaveLength(3);
      expect(docs.find((r) => r.kind === "PURCHASE")).toEqual(record);
      expect(docs.filter((r) => r.originalId === record.id)).toHaveLength(2);
      expect(docs.reduce((sum, r) => sum + r.creditChange, 0n)).toBe(6500n);
      expect(await f.balance()).toBe(6500n);
      expect(await ownerRecords(organizationId, f.b.id, 1)).toEqual([]);
      const statements = await ownerRecords(organizationId, f.a.id, 1);
      expect(statements).toHaveLength(3);
      expect(statements.find((r) => r.kind === "PURCHASE")?.remaining).toBe(
        6500n,
      );
      expect(
        await downloadReceipt(organizationId, f.a.id, record.id),
      ).toBeNull();
      const pdf = Buffer.from("synthetic");
      const { createHash } = await import("node:crypto");
      await db.billingRender.update({
        where: { recordId: record.id },
        data: {
          status: "READY",
          pdf,
          sha256: createHash("sha256").update(pdf).digest("hex"),
        },
      });
      await db.membership.create({
        data: { userId: f.a.id, organizationId, role: "ORGANIZATION_OWNER" },
      });
      expect(
        await downloadReceipt(organizationId, f.b.id, record.id),
      ).toBeNull();
      expect(await downloadReceipt(organizationId, f.a.id, record.id)).toEqual(
        new Uint8Array(pdf),
      );
      await Promise.all([
        dispatchBillingMail("https://example.org"),
        dispatchBillingMail("https://example.org"),
      ]);
      const mail = await db.mailMessage.findMany({ where: { organizationId } });
      expect(mail).toHaveLength(3);
      const receipt = mail.find((m) => m.template === "billing.v2.PURCHASE")!;
      expect(receipt.textBody).toContain("10.000 OMR");
      expect(receipt.htmlBody).not.toContain("portal-proof");
      const sink = vi.fn(async () => ({ providerMessageId: "sink-only" }));
      await processMailMessage({} as never, receipt.id, 1, 5, sink);
      await processMailMessage({} as never, receipt.id, 1, 5, sink);
      expect(sink).toHaveBeenCalledOnce();
      const adjustments = mail.filter((m) => m.id !== receipt.id);
      await processMailMessage(
        {} as never,
        adjustments[0]!.id,
        1,
        5,
        async () => {
          throw Object.assign(new Error("timeout after submission"), {
            code: "ETIMEDOUT",
          });
        },
      );
      await db.organization.update({
        where: { id: organizationId },
        data: { ownerUserId: f.b.id },
      });
      await processMailMessage({} as never, adjustments[1]!.id, 1, 5, sink);
      expect(sink).toHaveBeenCalledOnce();
      expect(
        await downloadReceipt(organizationId, f.a.id, record.id),
      ).toBeNull();
      const history = await billingHistory(scope);
      expect(history.flatMap((r) => r.deliveries).map((d) => d.state)).toEqual(
        expect.arrayContaining(["SMTP accepted", "FAILED", "SUPPRESSED"]),
      );
      for (const view of [
        "missing",
        "stale",
        "delivery",
        "render",
        "recent",
      ] as const)
        expect(Array.isArray(await billingQueue(view))).toBe(true);
    });
  },
  30000,
);
integration(
  "backfills eligible history silently, rejects altered replays and never resettles",
  async () => {
    await fixture(async (f) => {
      billingOn();
      const request = {
        channel: "online" as const,
        action: "BACKFILL" as const,
        actorId: f.b.id,
        paymentId: f.p.id,
        key: randomUUID(),
        reason: "HISTORICAL_COPY",
      };
      await Promise.all([billingAction(request), billingAction(request)]);
      await expect(
        billingAction({ ...request, actorId: f.a.id }),
      ).rejects.toThrow();
      const r = await db.billingRecord.findFirstOrThrow({
        where: { paymentId: f.p.id },
      });
      expect(r.historical).toBe(true);
      expect(
        await db.billingDelivery.count({ where: { recordId: r.id } }),
      ).toBe(0);
      await db.billingRender.update({
        where: { recordId: r.id },
        data: { status: "FAILED" },
      });
      await billingAction({
        ...request,
        action: "RETRY",
        reason: "RENDER_FAILURE",
        recordId: r.id,
        key: randomUUID(),
      });
      expect(
        (
          await db.billingRender.findUniqueOrThrow({
            where: { recordId: r.id },
          })
        ).status,
      ).toBe("PENDING");
      const resend = {
        ...request,
        action: "RESEND" as const,
        reason: "OWNER_REQUEST",
        recordId: r.id,
        key: randomUUID(),
      };
      await expect(billingAction(resend)).rejects.toThrow();
      await db.billingRender.update({
        where: { recordId: r.id },
        data: { status: "READY" },
      });
      vi.stubEnv("BILLING_EMAIL_MODE", "allowlist");
      vi.stubEnv("BILLING_EMAIL_ALLOWLIST", "other@example.org");
      await expect(billingAction(resend)).rejects.toThrow();
      vi.stubEnv("BILLING_EMAIL_ALLOWLIST", f.a.email.toUpperCase());
      await Promise.all([billingAction(resend), billingAction(resend)]);
      await expect(
        billingAction({ ...resend, key: randomUUID() }),
      ).rejects.toThrow();
      await dispatchBillingMail("https://example.org");
      const copies = await db.mailMessage.findMany({
        where: { organizationId: f.org.id },
      });
      expect(copies).toHaveLength(1);
      expect(copies[0]?.textBody).toContain("Reconstructed");
      expect(copies[0]?.recipient).toBe(f.a.email);
      expect(await f.balance()).toBe(10000n);
      expect(f.state.writes).toBe(0);
    });
  },
  30000,
);
integration(
  "excludes test transactions and test returns from documents and mail",
  async () => {
    billingOn();
    await fixture(async (f) => {
      expect(
        await db.billingRecord.count({ where: { paymentId: f.p.id } }),
      ).toBe(0);
      expect(
        await db.mailMessage.count({ where: { organizationId: f.org.id } }),
      ).toBe(0);
    }, "test");
  },
  30000,
);
integration(
  "suppresses delayed processing notices once settlement wins",
  async () => {
    billingOn();
    await fixture(
      async (f) => {
        const pending = await db.billingRecord.findFirstOrThrow({
          where: { paymentId: f.p.id, kind: "PROCESSING" },
          include: { render: true, deliveries: true },
        });
        expect(pending.render).toBeNull();
        expect(
          pending.deliveries[0]!.dueAt.getTime() - pending.issuedAt.getTime(),
        ).toBeGreaterThan(840000);
        await db.billingDelivery.updateMany({
          where: { recordId: pending.id },
          data: { dueAt: new Date(0) },
        });
        await dispatchBillingMail("https://example.org");
        expect(
          await db.billingDelivery.findFirstOrThrow({
            where: { recordId: pending.id },
          }),
        ).toMatchObject({ state: "SUPPRESSED", mailId: null });
        expect(
          await db.mailMessage.count({ where: { organizationId: f.org.id } }),
        ).toBe(1);
      },
      "live",
      true,
    );
  },
  30000,
);

integration(
  "compares settled sale, posted return, provider transfer and bank credit without writing",
  () =>
    fixture(async (f) => {
      const line = {
        transactionId: f.original.transactionId,
        orderId: f.original.orderId,
        method: "Card" as const,
        grossBaisa: 10000n,
        refundedBaisa: 2500n,
        feeBaisa: 125n,
      };
      const batch = {
        merchantId: "1234",
        transferBaisa: 7375n,
        bankBaisa: 7375n,
        lines: [line],
      };
      const compare = (data = batch, now = new Date()) =>
        db.$transaction((tx) => compareSettlement(tx, data, "1234", now));
      expect((await compare()).matched).toBe(false);
      f.sale.refunded_amount_cents = 2500;
      f.sale.is_refunded = true;
      await f.check();
      expect((await compare()).matched).toBe(false);
      await f.action(await f.open("2500", "EXTERNAL"), "APPROVE");
      expect(await compare()).toMatchObject({
        matched: true,
        lines: 1,
        issues: [],
      });
      expect((await compare({ ...batch, bankBaisa: 7374n })).bankMatches).toBe(
        false,
      );
      expect(
        (await compare({ ...batch, lines: [{ ...line, feeBaisa: 124n }] }))
          .transferMatches,
      ).toBe(false);
      expect(
        (await compare({ ...batch, lines: [{ ...line, orderId: "9" }] }))
          .matched,
      ).toBe(false);
      expect(
        (await compare(batch, new Date(Date.now() + 960000))).matched,
      ).toBe(false);
      await expect(compare({ ...batch, merchantId: "9999" })).rejects.toThrow();
      await expect(
        compare({ ...batch, lines: [line, line] }),
      ).rejects.toThrow();
      expect(await f.balance()).toBe(7500n);
      expect(f.state.writes).toBe(0);
    }),
  30000,
);
integration(
  "blocks an approved refund when pilot access is withdrawn before submission",
  () =>
    fixture(async (f) => {
      vi.stubEnv("PAYMOB_LIVE_AUDIENCE", "pilot");
      vi.stubEnv("PAYMOB_LIVE_PILOT_ORGANIZATIONS", f.org.id);
      const approved = await f.action(await f.open("2500"), "APPROVE");
      expect(await f.balance()).toBe(7500n);
      vi.stubEnv("PAYMOB_LIVE_AUDIENCE", "off");
      await processCharge(f.id);
      expect((await f.get(approved.id)).state).toBe("BLOCKED");
      expect(f.state.writes).toBe(0);
      expect(await f.balance()).toBe(10000n);
    }),
  30000,
);
integration(
  "isolates a synthetic OmanNet return from card approval and verifies the payout after confirmation",
  () =>
    fixture(
      async (f) => {
        expect(
          (await db.onlinePayment.findUniqueOrThrow({ where: { id: f.p.id } }))
            .method,
        ).toBe("OmanNet");
        const row = await f.open("2500");
        vi.stubEnv("PAYMOB_OMANNET_REFUNDS_ENABLED", "true");
        await expect(f.action(row, "APPROVE")).rejects.toThrow();
        expect(f.state.writes).toBe(0);
        vi.stubEnv("PAYMOB_LIVE_CAPABILITIES", "omannet-refund");
        await f.action(row, "APPROVE");
        await processCharge(f.id);
        expect(f.state.writes).toBe(1);
        f.sale.refunded_amount_cents = 2500;
        f.sale.is_refunded = true;
        await processCharge(f.id);
        expect((await f.get(row.id)).state).toBe("CONFIRMED");
        expect(await f.balance()).toBe(7500n);
        const result = await db.$transaction((tx) =>
          compareSettlement(
            tx,
            {
              merchantId: "1234",
              transferBaisa: 7400n,
              bankBaisa: 7400n,
              lines: [
                {
                  transactionId: f.original.transactionId,
                  orderId: f.original.orderId,
                  method: "OmanNet",
                  grossBaisa: 10000n,
                  refundedBaisa: 2500n,
                  feeBaisa: 100n,
                },
              ],
            },
            "1234",
          ),
        );
        expect(result.matched).toBe(true);
      },
      "live",
      false,
      true,
    ),
  30000,
);
