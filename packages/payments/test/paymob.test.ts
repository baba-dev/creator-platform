import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createPaymobIntention,
  readPaymobConfig,
  verifyPaymobTransaction,
} from "../src/paymob";

const env = {
  PAYMOB_ENABLED: "true",
  PAYMOB_MODE: "test",
  PAYMOB_SECRET_KEY: "sk_test_example",
  PAYMOB_PUBLIC_KEY: "pk_test_example",
  PAYMOB_HMAC_SECRET: "test-hmac-secret",
  PAYMOB_CARD_INTEGRATION_ID: "123",
  APP_URL: "https://example.com",
};
const obj = {
  amount_cents: 5000,
  created_at: "2026-12-08T00:00:00Z",
  currency: "OMR",
  error_occured: false,
  has_parent_transaction: false,
  id: 987,
  integration_id: 123,
  is_3d_secure: true,
  is_auth: false,
  is_capture: false,
  is_refunded: false,
  is_standalone_payment: true,
  is_voided: false,
  order: { id: 456 },
  owner: 789,
  pending: false,
  source_data: { pan: "1234", sub_type: "Visa", type: "card" },
  success: true,
};
const signature = createHmac("sha512", env.PAYMOB_HMAC_SECRET)
  .update(
    "50002026-12-08T00:00:00ZOMRfalsefalse987123truefalsefalsefalsetruefalse456789false1234Visacardtrue",
  )
  .digest("hex");

describe("Paymob Oman", () => {
  it("defaults off and rejects incomplete or ungated live configuration", () => {
    expect(readPaymobConfig({})).toBeNull();
    expect(() =>
      readPaymobConfig({ ...env, PAYMOB_HMAC_SECRET: "" }),
    ).toThrow();
    expect(() =>
      readPaymobConfig({
        ...env,
        PAYMOB_MODE: "live",
        PAYMOB_SECRET_KEY: "sk_live_example",
        PAYMOB_PUBLIC_KEY: "pk_live_example",
      }),
    ).toThrow();
  });

  it.each(["omn_", "om_", "oman_"])(
    "preserves Oman key pair %s for checkout",
    (prefix) => {
      const secretKey = prefix + env.PAYMOB_SECRET_KEY;
      const publicKey = prefix + env.PAYMOB_PUBLIC_KEY;
      expect(
        readPaymobConfig({
          ...env,
          PAYMOB_SECRET_KEY: secretKey,
          PAYMOB_PUBLIC_KEY: publicKey,
        }),
      ).toMatchObject({ secretKey, publicKey, mode: "test" });
    },
  );

  it.each([
    ["omn_sk_live_example", "omn_pk_live_example"],
    ["omn_sk_test_example", "omn_pk_live_example"],
    ["omn_sk_test_example", "pk_test_example"],
    ["egy_sk_test_example", "egy_pk_test_example"],
    ["omn_sk_test_", "omn_pk_test_example"],
    ["omn_sk_test_ example", "omn_pk_test_example"],
  ])("rejects invalid regional key pairs %#", (secretKey, publicKey) => {
    expect(() =>
      readPaymobConfig({
        ...env,
        PAYMOB_SECRET_KEY: secretKey,
        PAYMOB_PUBLIC_KEY: publicKey,
      }),
    ).toThrow("Invalid Paymob configuration.");
  });

  it("verifies signed fields and rejects tampering", () => {
    expect(
      verifyPaymobTransaction(
        { type: "TRANSACTION", obj },
        signature,
        env.PAYMOB_HMAC_SECRET,
      ),
    ).toMatchObject({
      amountBaisa: 5000n,
      outcome: "PAID",
      orderId: "456",
      transactionId: "987",
    });
    expect(
      verifyPaymobTransaction(
        { type: "TRANSACTION", obj: { ...obj, amount_cents: 1 } },
        signature,
        env.PAYMOB_HMAC_SECRET,
      ),
    ).toBeNull();
    expect(
      verifyPaymobTransaction(
        { type: "TRANSACTION", obj },
        "00".repeat(64),
        env.PAYMOB_HMAC_SECRET,
      ),
    ).toBeNull();
  });

  it("matches the Paymob processed callback example with a synthetic secret", () => {
    // Independent fixture computed from Paymob's published Step 2 string.
    // https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac/hmac-transaction-callback
    const example = {
      ...obj,
      amount_cents: 100000,
      created_at: "2024-06-13T11:33:44.592345",
      currency: "EGP",
      id: 192036465,
      integration_id: 4097558,
      order: { id: 217503754 },
      owner: 302852,
      source_data: { pan: "2346", sub_type: "MasterCard", type: "card" },
    };
    const expected =
      "de93afdacbe097b8b29a3822f252bc670643dbc064a1d300f6c6a8be205a11d2c3fec4da1ca641d735d850ca89d73522573cfc89a3b6acb5d208290d8347e957";
    expect(
      verifyPaymobTransaction(
        { type: "TRANSACTION", obj: example },
        expected,
        env.PAYMOB_HMAC_SECRET,
      ),
    ).toMatchObject({ orderId: "217503754", outcome: "PAID" });
  });

  it("rejects a modified or missing owner and the obsolete ownerless signature", () => {
    const omitted = createHmac("sha512", env.PAYMOB_HMAC_SECRET)
      .update(
        "50002026-12-08T00:00:00ZOMRfalsefalse987123truefalsefalsefalsetruefalse456false1234Visacardtrue",
      )
      .digest("hex");
    for (const owner of [undefined, null, 0, 790, {}, ""]) {
      expect(
        verifyPaymobTransaction(
          { type: "TRANSACTION", obj: { ...obj, owner } },
          signature,
          env.PAYMOB_HMAC_SECRET,
        ),
      ).toBeNull();
    }
    expect(
      verifyPaymobTransaction(
        { type: "TRANSACTION", obj },
        omitted,
        env.PAYMOB_HMAC_SECRET,
      ),
    ).toBeNull();
  });

  it("creates an OMR intention at the fixed regional endpoint", async () => {
    const config = readPaymobConfig(env)!;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "pi_test_example",
          intention_order_id: 456,
          special_reference: "payment-1",
          client_secret: "csk_test_example",
        }),
      ),
    );
    const result = await createPaymobIntention(
      config,
      {
        paymentId: "payment-1",
        organizationId: "fixture",
        amountBaisa: 5000n,
        billing: {
          first_name: "Test",
          last_name: "User",
          phone_number: "+96891234567",
          email: "test@example.com",
          country: "OMN",
          city: "Muscat",
          state: "Muscat",
          street: "Test",
          building: "1",
          apartment: "1",
          floor: "1",
        },
      },
      fetcher,
    );
    expect(result.orderId).toBe("456");
    expect(new URL(result.checkoutUrl).origin).toBe("https://oman.paymob.com");
    const call = fetcher.mock.calls[0]!;
    expect(call[0]).toBe("https://oman.paymob.com/v1/intention/");
    expect(JSON.parse(String(call[1]?.body))).toMatchObject({
      currency: "OMR",
      amount: 5000,
      payment_methods: [123],
    });
  });
});

it("pauses new purchases while retaining verification credentials", () => {
  const paused = readPaymobConfig({ ...env, PAYMOB_CHECKOUT_PAUSED: "true" })!;
  expect(paused.checkoutPaused).toBe(true);
  expect(
    verifyPaymobTransaction(
      { type: "TRANSACTION", obj },
      signature,
      paused.hmacSecret,
    )?.outcome,
  ).toBe("PAID");
});
