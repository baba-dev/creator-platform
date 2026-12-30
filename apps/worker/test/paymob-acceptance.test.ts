import { it, expect } from "vitest";
import { statementSchema } from "../src/paymob-acceptance";
it("accepts exact OMR integers only and rejects extra fields or test evidence", () => {
  const line = {
    transactionId: "11",
    orderId: "22",
    method: "OmanNet",
    grossBaisa: "5000",
    refundedBaisa: "0",
    feeBaisa: "50",
  };
  const input = {
    merchantId: "1",
    mode: "live",
    currency: "OMR",
    transferBaisa: "4950",
    bankBaisa: "4950",
    lines: [line],
  };
  expect(statementSchema.parse(input).bankBaisa).toBe(4950n);
  for (const patch of [
    { mode: "test" },
    { currency: "USD" },
    { bankBaisa: 4950 },
    { bankBaisa: "49.50" },
    { lines: [] },
    { lines: [{ ...line, pan: "x" }] },
    { lines: [{ ...line, feeBaisa: "-1" }] },
  ])
    expect(statementSchema.safeParse({ ...input, ...patch }).success).toBe(
      false,
    );
});
