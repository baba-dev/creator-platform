import { checkoutOffer } from "./activation";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const checkoutSeconds = 1800;
const origin = "https://oman.paymob.com";
export type PaymobMode = "test" | "live";
export interface PaymobConfig {
  mode: PaymobMode;
  secretKey: string;
  publicKey: string;
  hmacSecret: string;
  integrationIds: number[];
  omanNetId?: string;
  checkoutPaused?: boolean;
  appOrigin: string;
}

export function readPaymobConfig(
  env: NodeJS.ProcessEnv = process.env,
): PaymobConfig | null {
  if (!env.PAYMOB_ENABLED || env.PAYMOB_ENABLED === "false") return null;
  const mode = env.PAYMOB_MODE ?? "test";
  const secretKey = env.PAYMOB_SECRET_KEY ?? "";
  const publicKey = env.PAYMOB_PUBLIC_KEY ?? "";
  const hmacSecret = env.PAYMOB_HMAC_SECRET ?? "";
  // Paymob can prefix both keys with the merchant country. Preserve the
  // complete strings for the Intention API and Unified Checkout.
  const matchingKeys = ["", "omn_", "om_", "oman_"].some((prefix) => {
    const secretPrefix = prefix + "sk_" + mode + "_";
    const publicPrefix = prefix + "pk_" + mode + "_";
    return (
      secretKey.startsWith(secretPrefix) &&
      publicKey.startsWith(publicPrefix) &&
      secretKey.length > secretPrefix.length &&
      publicKey.length > publicPrefix.length &&
      !/\s/.test(secretKey) &&
      !/\s/.test(publicKey)
    );
  });
  const appUrl = new URL(env.APP_URL ?? "http://localhost");
  const rawIds = [
    env.PAYMOB_CARD_INTEGRATION_ID,
    env.PAYMOB_OMANNET_INTEGRATION_ID,
  ].filter((value): value is string => Boolean(value));
  const integrationIds = rawIds.map(Number);
  if (
    env.PAYMOB_ENABLED !== "true" ||
    (mode !== "test" && mode !== "live") ||
    !matchingKeys ||
    !hmacSecret.trim() ||
    !integrationIds.length ||
    rawIds.some((value) => !/^[1-9][0-9]*$/.test(value)) ||
    integrationIds.some((id) => !Number.isSafeInteger(id)) ||
    new Set(integrationIds).size !== integrationIds.length ||
    appUrl.protocol !== "https:" ||
    appUrl.username ||
    appUrl.password ||
    (mode === "live" &&
      (env.APP_ENV !== "production" ||
        env.PAYMOB_LIVE_ENABLED !== "true" ||
        env.PAYMOB_OMR_BAISA_CONFIRMED !== "true"))
  ) {
    throw new Error("Invalid Paymob configuration.");
  }
  return {
    mode,
    secretKey,
    publicKey,
    hmacSecret,
    integrationIds,
    omanNetId: env.PAYMOB_OMANNET_INTEGRATION_ID || undefined,
    checkoutPaused:
      env.PAYMOB_CHECKOUT_PAUSED !== undefined &&
      env.PAYMOB_CHECKOUT_PAUSED !== "false",
    appOrigin: appUrl.origin,
  };
}

export interface PaymobBilling {
  first_name: string;
  last_name: string;
  phone_number: string;
  email: string;
  country: string;
  city: string;
  state: string;
  street: string;
  building: string;
  apartment: string;
  floor: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function positiveId(value: unknown): string | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? String(value)
    : null;
}

export async function createPaymobIntention(
  config: PaymobConfig,
  input: {
    paymentId: string;
    organizationId: string;
    amountBaisa: bigint;
    billing: PaymobBilling;
  },
  fetcher: typeof fetch = fetch,
) {
  const offer = checkoutOffer(config, input.organizationId);
  if (!offer || (offer.pilot && input.amountBaisa !== 5000n))
    throw new Error("Checkout paused.");
  if (input.amountBaisa <= 0n || input.amountBaisa > 1_000_000n) {
    throw new Error("Invalid checkout amount.");
  }
  // The API requires a JSON number. All arithmetic remains bigint; the
  // bounded conversion is exact and occurs only at the transport boundary.
  const amount = Number(input.amountBaisa);
  const response = await fetcher(`${origin}/v1/intention/`, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Token ${config.secretKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount,
      currency: "OMR",
      payment_methods: offer.config.integrationIds,
      items: [{ name: "Creators credits", amount, quantity: 1 }],
      billing_data: input.billing,
      special_reference: input.paymentId,
      expiration: checkoutSeconds,
      notification_url: `${config.appOrigin}/api/webhooks/paymob`,
      redirection_url: `${config.appOrigin}/api/billing/paymob/return/${input.paymentId}`,
    }),
  });
  if (!response.ok) throw new Error("Paymob intention not confirmed.");
  const data = record(await response.json());
  const orderId = positiveId(data?.intention_order_id);
  if (
    !data ||
    !orderId ||
    typeof data.id !== "string" ||
    !data.id ||
    typeof data.client_secret !== "string" ||
    !data.client_secret ||
    data.special_reference !== input.paymentId
  ) {
    throw new Error("Invalid Paymob intention response.");
  }
  const checkout = new URL("/unifiedcheckout/", origin);
  checkout.searchParams.set("publicKey", config.publicKey);
  checkout.searchParams.set("clientSecret", data.client_secret);
  return { orderId, intentionId: data.id, checkoutUrl: checkout.toString() };
}

export interface VerifiedPaymobTransaction {
  orderId: string;
  transactionId: string;
  amountBaisa: bigint;
  currency: string;
  integrationId: string;
  outcome: "PENDING" | "FAILED" | "PAID" | "REVIEW";
  signature: string;
}

// The provider signs this exact ordered field sequence, not raw JSON.
// Reject absent or incorrectly typed fields rather than inventing defaults.
export function verifyPaymobTransaction(
  body: unknown,
  signature: string,
  secret: string,
): VerifiedPaymobTransaction | null {
  const envelope = record(body);
  const obj = record(envelope?.obj);
  const order = record(obj?.order);
  const source = record(obj?.source_data);
  if (
    envelope?.type !== "TRANSACTION" ||
    !obj ||
    !order ||
    !source ||
    !/^[a-fA-F0-9]{128}$/.test(signature)
  )
    return null;
  const orderId = positiveId(order.id);
  const transactionId = positiveId(obj.id);
  const integrationId = positiveId(obj.integration_id);
  const amount = positiveId(obj.amount_cents);
  const flags = [
    "error_occured",
    "has_parent_transaction",
    "is_3d_secure",
    "is_auth",
    "is_capture",
    "is_refunded",
    "is_standalone_payment",
    "is_voided",
    "pending",
    "success",
  ];
  if (
    !orderId ||
    !transactionId ||
    !integrationId ||
    !positiveId(obj.owner) ||
    !amount ||
    typeof obj.created_at !== "string" ||
    typeof obj.currency !== "string" ||
    !/^[A-Z]{3}$/.test(obj.currency) ||
    flags.some((key) => typeof obj[key] !== "boolean") ||
    [source.pan, source.sub_type, source.type].some(
      (value) => typeof value !== "string" && value !== null,
    )
  )
    return null;
  const fields = [
    obj.amount_cents,
    obj.created_at,
    obj.currency,
    obj.error_occured,
    obj.has_parent_transaction,
    obj.id,
    obj.integration_id,
    obj.is_3d_secure,
    obj.is_auth,
    obj.is_capture,
    obj.is_refunded,
    obj.is_standalone_payment,
    obj.is_voided,
    order.id,
    obj.owner,
    obj.pending,
    source.pan,
    source.sub_type,
    source.type,
    obj.success,
  ];
  const expected = createHmac("sha512", secret)
    .update(fields.map(String).join(""))
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return null;
  const review =
    obj.has_parent_transaction ||
    obj.is_refunded ||
    obj.is_voided ||
    obj.is_auth ||
    obj.is_capture ||
    !obj.is_standalone_payment;
  const outcome = review
    ? "REVIEW"
    : obj.pending
      ? "PENDING"
      : obj.success && !obj.error_occured
        ? "PAID"
        : "FAILED";
  return {
    orderId,
    transactionId,
    integrationId,
    amountBaisa: BigInt(amount),
    currency: obj.currency,
    outcome,
    // Deduplicate on a digest. Never store the callback authenticator.
    signature: createHash("sha256").update(expected).digest("hex"),
  };
}
