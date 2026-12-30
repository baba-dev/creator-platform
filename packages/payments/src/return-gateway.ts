import { livePolicy } from "./activation";
import type { Prisma } from "@aiwa/db";
import { inquiryConfig } from "./inquiry";
import { readPaymobConfig } from "./paymob";
export type Charge = Prisma.PaymentChargeGetPayload<{
  include: { payment: true };
}>;
type Config = NonNullable<ReturnType<typeof inquiryConfig>>;
export function returnConfig() {
  const base = readPaymobConfig();
  return base && inquiryConfig(base, process.env);
}
function switchesEnabled(
  mode: string,
  method: string | null,
  kind: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (
    mode !== "test" &&
    (mode !== "live" || env.PAYMOB_LIVE_RETURNS_ENABLED !== "true")
  )
    return false;
  if (kind === "VOID")
    return method === "Card" && env.PAYMOB_VOIDS_ENABLED === "true";
  return (
    kind === "REFUND" &&
    env.PAYMOB_REFUNDS_ENABLED === "true" &&
    (method === "Card" ||
      (method === "OmanNet" && env.PAYMOB_OMANNET_REFUNDS_ENABLED === "true"))
  );
}
export function returnAvailability(
  mode: string,
  method: string | null,
  kind: string,
  env: NodeJS.ProcessEnv = process.env,
  organizationId?: string,
) {
  if (!switchesEnabled(mode, method, kind, env)) return "Disabled";
  if (mode === "test") return "Enabled";
  const policy = livePolicy(env);
  const key =
    kind === "VOID"
      ? "card-void"
      : method === "Card"
        ? "card-refund"
        : "omannet-refund";
  if (
    !policy.configured(key) ||
    (organizationId !== undefined && !policy.allows(key, organizationId))
  )
    return "Disabled";
  return policy.scope === "pilot" ? "Pilot only" : "Enabled";
}
export function canSubmit(
  mode: string,
  method: string | null,
  kind: string,
  env: NodeJS.ProcessEnv = process.env,
  organizationId = "",
) {
  return (
    returnAvailability(mode, method, kind, env, organizationId) !== "Disabled"
  );
}
const api = "https://oman.paymob.com/api/";
function obj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Missing evidence");
  return value as Record<string, unknown>;
}
function integer(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error("Invalid amount");
  return BigInt(value);
}
function id(value: unknown) {
  const n = integer(value);
  if (!n) throw Error("Missing identifier");
  return String(n);
}
async function request(
  path: string,
  body: object | null,
  authorization?: string,
) {
  const response = await fetch(api + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(8500),
    headers: {
      "Content-Type": "application/json",
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw Error("Provider unavailable");
  return obj(await response.json());
}
export type ChargeSnapshot = {
  ownerId: string;
  refundedBaisa: bigint;
  voided: boolean;
  settled: boolean;
  method: string;
};
// Only authoritative original-sale evidence can change financial state.
// A webhook or a child response is a wake-up signal, never a debit instruction.
export async function inspectCharge(
  config: Config,
  c: Charge,
): Promise<ChargeSnapshot> {
  if (
    !/^[1-9]\d*$/.test(c.transactionId) ||
    c.mode !== config.mode ||
    c.payment.mode !== config.mode
  )
    throw Error("Invalid scope");
  const { token } = await request("auth/tokens", { api_key: config.apiKey });
  if (typeof token !== "string" || !token.trim()) throw Error("No token");
  const t = await request(
    "acceptance/transactions/" + c.transactionId,
    null,
    "Bearer " + token,
  );
  const order = obj(t.order),
    p = c.payment,
    integration = id(t.integration_id);
  if (
    id(t.id) !== c.transactionId ||
    id(t.owner) !== config.owner ||
    (c.ownerId && c.ownerId !== config.owner) ||
    t.is_live !== (config.mode === "live") ||
    id(order.id) !== p.providerOrderId ||
    order.merchant_order_id !== p.id ||
    t.currency !== "OMR" ||
    p.currency !== "OMR" ||
    integer(t.amount_cents) !== c.amountBaisa ||
    c.amountBaisa !== p.amountBaisa ||
    !config.integrationIds.map(String).includes(integration) ||
    !Array.isArray(p.integrationIds) ||
    !p.integrationIds.includes(integration) ||
    t.success !== true ||
    t.is_standalone_payment !== true ||
    [
      "pending",
      "is_auth",
      "is_capture",
      "has_parent_transaction",
      "is_void",
      "is_refund",
      "is_cashout",
      "is_internal_refund",
      "error_occured",
    ].some((k) => t[k] !== false) ||
    typeof t.is_voided !== "boolean" ||
    typeof t.is_refunded !== "boolean" ||
    typeof t.is_settled !== "boolean"
  )
    throw Error("Unverified charge");
  const refundedBaisa = integer(t.refunded_amount_cents);
  if (
    refundedBaisa > c.amountBaisa ||
    (t.is_voided && refundedBaisa > 0n) ||
    (t.is_refunded && refundedBaisa === 0n) ||
    (t.refunded_amount_cents_int !== undefined &&
      integer(t.refunded_amount_cents_int) !== refundedBaisa)
  )
    throw Error("Inconsistent return");
  const method = integration === p.omanNetId ? "OmanNet" : "Card";
  if (
    (method === "OmanNet") !== (config.omanNetId === integration) ||
    (c.funded && p.method && p.method !== method) ||
    (c.method && c.method !== method)
  )
    throw Error("Method changed");
  return {
    ownerId: config.owner,
    refundedBaisa,
    voided: t.is_voided,
    settled: t.is_settled,
    method,
  };
}

export async function submitReturn(
  config: Config,
  c: Charge,
  kind: string,
  amount: bigint,
) {
  if (
    !canSubmit(c.mode, c.method, kind, process.env, c.payment.organizationId) ||
    config.mode !== c.mode ||
    amount <= 0n ||
    amount > c.amountBaisa ||
    (kind === "VOID" && amount !== c.amountBaisa)
  )
    throw Error("Returns paused");
  const refund = kind === "REFUND";
  const child = await request(
    "acceptance/void_refund/" + (refund ? "refund" : "void"),
    {
      transaction_id: c.transactionId,
      ...(refund ? { amount_cents: amount.toString() } : {}),
    },
    "Token " + config.secretKey,
  );
  return validateChild(config, c, child, kind, amount);
}
function validateChild(
  config: Config,
  c: Charge,
  child: Record<string, unknown>,
  kind: string,
  amount: bigint,
) {
  const refund = kind === "REFUND";
  if (
    id(obj(child.order).id) !== c.payment.providerOrderId ||
    id(child.id) === c.transactionId ||
    child[refund ? "is_void" : "is_refund"] !== false ||
    id(child.parent_transaction) !== c.transactionId ||
    id(child.owner) !== config.owner ||
    child.is_live !== (c.mode === "live") ||
    child.currency !== "OMR" ||
    integer(child.amount_cents) !== amount ||
    child[refund ? "is_refund" : "is_void"] !== true ||
    child.has_parent_transaction !== true ||
    typeof child.pending !== "boolean" ||
    typeof child.success !== "boolean" ||
    child.error_occured !== false
  )
    throw Error("Unknown response");
  return {
    id: c.mode + ":" + id(child.id),
    pending: child.pending,
    success: child.success,
  };
}

// A timeout leaves no trustworthy operation identifier. Recover it from a
// signed callback or an operator-supplied ID, then verify the child directly.
export async function inspectChild(
  config: Config,
  c: Charge,
  transaction: string,
  kind: string,
  amount: bigint,
  dispatched: Date,
) {
  if (!/^[1-9]\d{0,15}$/.test(transaction)) throw Error("Invalid return id");
  const { token } = await request("auth/tokens", { api_key: config.apiKey });
  if (typeof token !== "string" || !token.trim()) throw Error("No token");
  const child = await request(
    "acceptance/transactions/" + transaction,
    null,
    "Bearer " + token,
  );
  const created = child.created_at;
  if (
    id(child.id) !== transaction ||
    typeof created !== "string" ||
    !/(Z|[+-]\d\d:\d\d)$/.test(created) ||
    !(
      Date.parse(created) >= +dispatched - 1000 &&
      Date.parse(created) <= Date.now() + 60000
    )
  )
    throw Error("Unbound return");
  return validateChild(config, c, child, kind, amount);
}
