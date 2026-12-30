import { it, expect, afterEach, vi } from "vitest";
import { checkoutOffer, livePolicy } from "../src/activation";
import { checkoutOptions } from "../src/customer-billing";
import { gatewayDiagnostics } from "../src/inquiry";
import { canSubmit } from "../src/return-gateway";
import { createPaymobIntention, readPaymobConfig } from "../src/paymob";

const org = "c" + "a".repeat(24);
const env = {
  APP_ENV: "production",
  APP_URL: "https://example.org",
  PAYMOB_MODE: "live",
  PAYMOB_ENABLED: "true",
  PAYMOB_LIVE_ENABLED: "true",
  PAYMOB_OMR_BAISA_CONFIRMED: "true",
  PAYMOB_CARD_INTEGRATION_ID: "11",
  PAYMOB_OMANNET_INTEGRATION_ID: "22",
  PAYMOB_SECRET_KEY: "sk_live_example",
  PAYMOB_PUBLIC_KEY: "pk_live_example",
  PAYMOB_HMAC_SECRET: "fixture",
  PAYMOB_LIVE_AUDIENCE: "pilot",
  PAYMOB_LIVE_PILOT_ORGANIZATIONS: org,
  PAYMOB_LIVE_CAPABILITIES: "omannet",
  PAYMOB_LIVE_RETURNS_ENABLED: "true",
  PAYMOB_REFUNDS_ENABLED: "true",
  PAYMOB_OMANNET_REFUNDS_ENABLED: "true",
  PAYMOB_VOIDS_ENABLED: "true",
} as NodeJS.ProcessEnv;
const config = readPaymobConfig(env)!;
afterEach(() => vi.unstubAllEnvs());
it("keeps live checkout closed on absent, invalid and contradictory scopes", () => {
  expect(checkoutOffer(config, org, {} as NodeJS.ProcessEnv)).toBeNull();
  for (const patch of [
    { PAYMOB_LIVE_AUDIENCE: "all" },
    { PAYMOB_LIVE_AUDIENCE: "on" },
    { PAYMOB_LIVE_PILOT_ORGANIZATIONS: "*" },
    { PAYMOB_LIVE_CAPABILITIES: "card,typo" },
    { PAYMOB_LIVE_PILOT_ORGANIZATIONS: "" },
  ]) {
    const invalid = { ...env, ...patch };
    expect(livePolicy(invalid).scope).toBe("invalid");
    expect(checkoutOffer(config, org, invalid)).toBeNull();
  }
  expect(config.integrationIds).toEqual([11, 22]);
});
it("limits the offer and the actual intention to the same authorized method and amount", async () => {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  expect(checkoutOptions("other")).toBeNull();
  expect(checkoutOptions(org)?.methods).toEqual(["OmanNet"]);
  expect(checkoutOptions(org)?.packages.map((p) => p.amount)).toEqual(["5000"]);
  const diagnostics = gatewayDiagnostics(env);
  expect(diagnostics.methods).toBe("OmanNet");
  expect(JSON.stringify(diagnostics)).not.toContain(org);
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json({
        id: "example",
        intention_order_id: 222,
        client_secret: "example",
        special_reference: "pay",
      }),
    );
  const input = {
    paymentId: "pay",
    organizationId: org,
    amountBaisa: 5000n,
    billing: {
      first_name: "a",
      last_name: "b",
      phone_number: "123",
      email: "owner@example.org",
      country: "OMN",
      city: "X",
      state: "X",
      street: "1",
      building: "1",
      floor: "1",
      apartment: "1",
    },
  };
  await expect(
    createPaymobIntention(config, { ...input, amountBaisa: 10000n }, send),
  ).rejects.toThrow();
  await expect(
    createPaymobIntention(config, { ...input, organizationId: "other" }, send),
  ).rejects.toThrow();
  await createPaymobIntention(config, input, send);
  expect(send).toHaveBeenCalledOnce();
  expect(JSON.parse(String(send.mock.calls[0]![1]?.body))).toMatchObject({
    amount: 5000,
    payment_methods: [22],
  });
  vi.stubEnv("PAYMOB_LIVE_CAPABILITIES", "card");
  expect(checkoutOptions(org)?.methods).toEqual(["Visa", "Mastercard"]);
  expect(config.integrationIds).toEqual([11, 22]);
});
it("isolates card refunds, voids and OmanNet returns even with the PAY-6 switches on", () => {
  const scoped = { ...env, PAYMOB_LIVE_CAPABILITIES: "omannet-refund" };
  expect(canSubmit("live", "OmanNet", "REFUND", env, org)).toBe(false);
  expect(canSubmit("live", "OmanNet", "REFUND", scoped, org)).toBe(true);
  expect(canSubmit("live", "OmanNet", "REFUND", scoped, "other")).toBe(false);
  expect(canSubmit("live", "Card", "REFUND", scoped, org)).toBe(false);
  expect(canSubmit("live", "OmanNet", "VOID", scoped, org)).toBe(false);
  expect(
    canSubmit(
      "live",
      "Card",
      "VOID",
      { ...env, PAYMOB_LIVE_CAPABILITIES: "card-void" },
      org,
    ),
  ).toBe(true);
});
