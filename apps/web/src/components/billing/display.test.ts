import { it, expect } from "vitest";
import type { CustomerPayment } from "@aiwa/payments";
import { money, digits, receipt } from "./display";
const paid: CustomerPayment = {
  id: "reference1",
  test: false,
  status: "PAID",
  amount: "10000",
  credits: "10000",
  createdAt: "2026-01-01T00:00:00Z",
  paidAt: "2026-01-01T00:00:00Z",
  expiresAt: null,
  method: "OmanNet",
};
it("preserves baisa and credit precision", () => {
  expect(money("5")).toBe("0.005 OMR");
  expect(money("12345")).toBe("12.345 OMR");
  expect(digits("9007199254740993")).toBe("9,007,199,254,740,993");
});
it("only issues receipts for confirmed live payments", () => {
  expect(receipt(paid, "Workspace")).toContain("10.000 OMR");
  expect(
    receipt({ ...paid, test: true, status: "TEST_PAID" }, "Workspace"),
  ).toBeNull();
  expect(receipt({ ...paid, status: "REVIEW" }, "Workspace")).toBeNull();
  expect(receipt({ ...paid, paidAt: null }, "Workspace")).toBeNull();
});
