import { afterEach, expect, it, vi } from "vitest";
import { checkoutOptions, customerPayment } from "../src/customer-billing";
afterEach(() => vi.unstubAllEnvs());
it("only exposes configured methods, public package data and mode", () => {
  const env = {
    PAYMOB_ENABLED: "true",
    PAYMOB_MODE: "test",
    PAYMOB_CHECKOUT_PAUSED: "false",
    PAYMOB_SECRET_KEY: "sk_test_fixture",
    PAYMOB_PUBLIC_KEY: "pk_test_fixture",
    PAYMOB_HMAC_SECRET: "fixture",
    PAYMOB_OMANNET_INTEGRATION_ID: "456",
    PAYMOB_CARD_INTEGRATION_ID: "",
    APP_URL: "https://example.org",
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const test = checkoutOptions();
  expect(test?.methods).toEqual(["OmanNet"]);
  expect(test?.packages.map((x) => x.amount)).toEqual([
    "5000",
    "10000",
    "25000",
    "50000",
  ]);
  expect(JSON.stringify(test)).not.toMatch(/456|fixture/);
  vi.stubEnv("PAYMOB_CHECKOUT_PAUSED", "true");
  expect(checkoutOptions()).toBeNull();
  vi.stubEnv("PAYMOB_CHECKOUT_PAUSED", "false");
  vi.stubEnv("PAYMOB_SECRET_KEY", "");
  expect(checkoutOptions()).toBeNull();
});
it("expires abandoned checkout only and strips internal data", () => {
  const row = {
    id: "local",
    createdAt: new Date(0),
    expiresAt: new Date(500),
    paidAt: null,
    status: "PENDING" as const,
    amountBaisa: 5000n,
    creditsGranted: 0n,
    method: null,
    mode: "test",
    providerOrderId: "sensitive",
  };
  expect(customerPayment(row, new Date(499)).status).toBe("PENDING");
  expect(customerPayment(row, new Date(500)).status).toBe("EXPIRED");
  expect(customerPayment({ ...row, status: "PROCESSING" }).status).toBe(
    "PROCESSING",
  );
  expect(customerPayment(row)).not.toHaveProperty("providerOrderId");
});
