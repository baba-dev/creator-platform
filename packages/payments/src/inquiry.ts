import { livePolicy } from "./activation";
import { createHash, randomUUID } from "node:crypto";
import { db, Prisma } from "@aiwa/db";
import {
  readPaymobConfig,
  type PaymobConfig,
  type VerifiedPaymobTransaction,
} from "./paymob";
import { settleInTransaction, recoverInbox } from "./online-payments";

type Config = PaymobConfig & { apiKey: string; owner: string };
type Payment = Prisma.OnlinePaymentGetPayload<object>;
type Evidence =
  | VerifiedPaymobTransaction
  | "MISMATCH"
  | "UNAVAILABLE"
  | "PENDING"
  | "UNCONFIRMED"
  | "REVIEW";
export const inquiryReasons = [
  "MISSING_CALLBACK",
  "CUSTOMER_QUERY",
  "DUPLICATE_CHECK",
] as const;
const minute = 60000;

export function inquiryConfig(
  base: PaymobConfig,
  env: NodeJS.ProcessEnv,
): Config | null {
  const apiKey = env.PAYMOB_API_KEY,
    owner = env.PAYMOB_INQUIRY_OWNER_ID;
  if (
    env.PAYMOB_INQUIRY_ENABLED !== "true" ||
    !apiKey ||
    /\s/.test(apiKey) ||
    !owner ||
    !/^[1-9]\d*$/.test(owner)
  )
    return null;
  return { ...base, apiKey, owner };
}

export function gatewayDiagnostics(env: NodeJS.ProcessEnv = process.env) {
  let config: PaymobConfig | null = null;
  let invalid = false;
  try {
    config = readPaymobConfig(env);
  } catch {
    invalid = true;
  }
  const policy = livePolicy(env);
  const live = config?.mode === "live";
  const allowed = config?.integrationIds.filter(
    (id) =>
      !live ||
      policy.configured(String(id) === config?.omanNetId ? "omannet" : "card"),
  );
  return {
    mode: config?.mode ?? null,
    checkout:
      invalid || (live && policy.scope === "invalid")
        ? "Invalid configuration"
        : !config
          ? "Disabled"
          : config.checkoutPaused || !allowed?.length
            ? "Paused"
            : live && policy.scope === "pilot"
              ? "Pilot · OMR 5 only"
              : "Enabled",
    methods:
      allowed
        ?.map((id) => (String(id) === config?.omanNetId ? "OmanNet" : "Card"))
        .join(" + ") || "—",
    inquiry:
      config && inquiryConfig(config, env)
        ? "Enabled"
        : env.PAYMOB_INQUIRY_ENABLED === "true"
          ? "Check configuration"
          : "Disabled",
  };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function id(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? String(value)
    : null;
}

// Strictly a read operation. Never repeat an intention, log a response or use browser data.
export async function inquire(
  config: Config,
  payment: Payment,
  fetcher: typeof fetch = fetch,
): Promise<Evidence> {
  async function post(path: string, body: object, token?: string) {
    const response = await fetcher("https://oman.paymob.com/api/" + path, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(7500),
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error("Inquiry unavailable");
    return object(await response.json());
  }
  try {
    const { token } = await post("auth/tokens", { api_key: config.apiKey });
    if (typeof token !== "string" || !token.trim()) return "UNAVAILABLE";
    const t = await post(
      "ecommerce/orders/transaction_inquiry",
      {
        auth_token: token,
        ...(payment.providerOrderId
          ? { order_id: payment.providerOrderId }
          : { merchant_order_id: payment.id }),
      },
      token,
    );
    const order = object(t.order),
      orderId = id(order.id),
      transactionId = id(t.id),
      integrationId = id(t.integration_id),
      amount = id(t.amount_cents);
    if (
      !transactionId ||
      !integrationId ||
      !orderId ||
      !amount ||
      payment.mode !== config.mode ||
      id(t.owner) !== config.owner ||
      t.is_live !== (config.mode === "live") ||
      order.merchant_order_id !== payment.id ||
      (payment.providerOrderId !== null &&
        orderId !== payment.providerOrderId) ||
      payment.currency !== "OMR" ||
      t.currency !== payment.currency ||
      BigInt(amount) !== payment.amountBaisa ||
      !config.integrationIds.includes(Number(integrationId)) ||
      !Array.isArray(payment.integrationIds) ||
      !payment.integrationIds.includes(integrationId)
    )
      return "MISMATCH";
    if (
      t.is_standalone_payment !== true ||
      [
        "has_parent_transaction",
        "is_refunded",
        "is_voided",
        "is_auth",
        "is_capture",
        "is_refund",
        "is_void",
        "is_internal_refund",
        "is_cashout",
      ].some((k) => t[k] !== false) ||
      t.refunded_amount_cents !== 0 ||
      (t.refunded_amount_cents_int !== undefined &&
        t.refunded_amount_cents_int !== 0)
    )
      return "REVIEW";
    if (t.pending === true) return "PENDING";
    if (t.pending !== false || t.success !== true || t.error_occured !== false)
      return "UNCONFIRMED";
    return {
      transactionId,
      orderId,
      integrationId,
      currency: "OMR",
      amountBaisa: BigInt(amount),
      outcome: "PAID",
      signature: createHash("sha256")
        .update(
          [
            "inquiry",
            config.mode,
            orderId,
            transactionId,
            integrationId,
            amount,
          ].join(":"),
        )
        .digest("hex"),
    };
  } catch {
    return "UNAVAILABLE";
  }
}

type Request = {
  paymentId: string;
  id: string;
  actorId: string;
  reason: (typeof inquiryReasons)[number];
};
async function lockPayment(tx: Prisma.TransactionClient, paymentId: string) {
  await tx.$queryRaw`SELECT id FROM OnlinePayment WHERE id=${paymentId} FOR UPDATE`;
  return tx.onlinePayment.findUnique({ where: { id: paymentId } });
}
const isolationLevel = Prisma.TransactionIsolationLevel.ReadCommitted;
async function enqueue(
  config: Config,
  request:
    | Request
    | { paymentId: string; id: string; actorId: null; reason: "SCHEDULED" },
) {
  const { paymentId, id, actorId, reason } = request;
  return db.$transaction(
    async (tx) => {
      const p = await lockPayment(tx, paymentId);
      if (
        !p ||
        p.mode !== config.mode ||
        (p.status === "CREATING" && Date.now() - +p.createdAt < 5 * minute)
      )
        return "blocked";
      const existing = await tx.paymentInquiry.findUnique({ where: { id } });
      if (existing)
        return existing.paymentId === paymentId &&
          existing.actorId === actorId &&
          existing.reason === reason
          ? "accepted"
          : "conflict";
      if (
        await tx.paymentInquiry.findUnique({
          where: { openPaymentId: paymentId },
        })
      )
        return "busy";
      if (
        !actorId &&
        (p.paidAt ||
          p.status === "REVIEW" ||
          (p.nextInquiryAt && p.nextInquiryAt > new Date()))
      )
        return "blocked";
      await tx.paymentInquiry.create({
        data: { ...request, openPaymentId: paymentId },
      });
      await tx.auditEvent.create({
        data: {
          actorUserId: actorId,
          organizationId: p.organizationId,
          action: "online_payment.inquiry_requested",
          targetType: "OnlinePayment",
          targetId: p.id,
          requestId: id,
          metadata: { reason },
        },
      });
      return "accepted";
    },
    { isolationLevel },
  );
}
export async function requestInquiry(request: Request) {
  const base = readPaymobConfig();
  const config = base && inquiryConfig(base, process.env);
  return config ? enqueue(config, request) : "disabled";
}

async function applyEvidence(
  tx: Prisma.TransactionClient,
  p: Payment,
  config: Config,
  evidence: Evidence,
) {
  if (typeof evidence === "string") return evidence;
  if (p.providerOrderId && p.providerOrderId !== evidence.orderId)
    return "MISMATCH";
  if (!p.providerOrderId) {
    // Only a merchant-reference match can repair a lost intention response.
    if (
      (p.status !== "UNKNOWN" && p.status !== "CREATING") ||
      (await tx.onlinePayment.findUnique({
        where: { providerOrderId: evidence.orderId },
      }))
    )
      return "REVIEW";
    await tx.onlinePayment.update({
      where: { id: p.id },
      data: { providerOrderId: evidence.orderId },
    });
  }
  // Give any known signed refund or conflicting charge priority over inquiry.
  const conflict = await tx.paymobInbox.findFirst({
    where: {
      mode: p.mode,
      orderId: evidence.orderId,
      OR: [
        { outcome: "REVIEW" },
        { outcome: "PAID", transactionId: { not: evidence.transactionId } },
        { currency: { not: p.currency } },
        { amountBaisa: { not: p.amountBaisa } },
      ],
    },
    select: { outcome: true },
  });
  if (conflict) {
    await tx.onlinePayment.update({
      where: { id: p.id },
      data: { status: "REVIEW" },
    });
    return "REVIEW";
  }
  const result = await settleInTransaction(tx, config, evidence, "INQUIRY");
  if (result === "settled") return "RECOVERED";
  if (
    result === "review" ||
    p.status === "REVIEW" ||
    p.providerTransactionId !== evidence.transactionId
  )
    return "REVIEW";
  return "VERIFIED";
}

export async function processInquiry(
  config: Config,
  id: string,
  fetcher: typeof fetch = fetch,
) {
  const claim = randomUUID();
  const now = new Date();
  // Resolve the mode before the conditional claim. A joined UPDATE can
  // lock the inquiry before the order, inverting the completion lock order.
  const candidate = await db.paymentInquiry.findFirst({
    where: { id, finishedAt: null, payment: { mode: config.mode } },
    select: { paymentId: true },
  });
  if (!candidate) return;
  const leased = await db.paymentInquiry.updateMany({
    where: {
      id,
      paymentId: candidate.paymentId,
      finishedAt: null,
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    data: { claim, leaseUntil: new Date(+now + minute) },
  });
  if (!leased.count) return;
  const job = await db.paymentInquiry.findUniqueOrThrow({
    where: { id },
    include: { payment: true },
  });
  const evidence = await inquire(config, job.payment, fetcher);
  return db.$transaction(
    async (tx) => {
      const p = await lockPayment(tx, job.paymentId);
      if (!p || p.mode !== config.mode) return;
      const finishedAt = new Date();
      const closed = await tx.paymentInquiry.updateMany({
        where: { id, claim, finishedAt: null, leaseUntil: { gt: finishedAt } },
        data: {
          finishedAt,
          openPaymentId: null,
          claim: null,
          leaseUntil: null,
        },
      });
      if (!closed.count) return;
      const result = await applyEvidence(tx, p, config, evidence);
      const interval = +finishedAt - +p.createdAt < 60 * minute ? 15 : 360;
      await tx.onlinePayment.update({
        where: { id: p.id },
        data: {
          lastInquiryResult: result,
          nextInquiryAt: new Date(+finishedAt + interval * minute),
        },
      });
      await tx.paymentInquiry.update({ where: { id }, data: { result } });
      await tx.auditEvent.create({
        data: {
          organizationId: p.organizationId,
          action: "online_payment.inquiry_completed",
          targetType: "OnlinePayment",
          targetId: p.id,
          requestId: id,
          metadata: { result, reason: job.reason },
        },
      });
      return result;
    },
    { isolationLevel },
  );
}

export async function reconcilePayments(stopping = () => false) {
  const base = readPaymobConfig();
  if (!base) return;
  await recoverInbox(base);
  const config = inquiryConfig(base, process.env);
  if (!config || stopping()) return;
  const now = Date.now();
  const due = await db.onlinePayment.findMany({
    where: {
      mode: config.mode,
      paidAt: null,
      status: {
        in: [
          "PENDING",
          "PROCESSING",
          "EXPIRED",
          "UNKNOWN",
          "FAILED",
          "CREATING",
        ],
      },
      createdAt: {
        gte: new Date(now - 7 * 24 * 60 * minute),
        lte: new Date(now - 5 * minute),
      },
      OR: [{ nextInquiryAt: null }, { nextInquiryAt: { lte: new Date(now) } }],
      inquiries: { none: { finishedAt: null } },
    },
    select: { id: true },
    orderBy: [{ nextInquiryAt: "asc" }, { createdAt: "asc" }],
    take: 5,
  });
  for (const p of due) {
    if (stopping()) return;
    await enqueue(config, {
      paymentId: p.id,
      id: randomUUID(),
      actorId: null,
      reason: "SCHEDULED",
    });
  }
  const jobs = await db.paymentInquiry.findMany({
    where: {
      payment: { mode: config.mode },
      finishedAt: null,
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }],
    },
    orderBy: [{ actorId: "desc" }, { createdAt: "asc" }],
    take: 6,
    select: { id: true },
  });
  for (const job of jobs) {
    if (stopping()) break;
    await processInquiry(config, job.id);
  }
}
