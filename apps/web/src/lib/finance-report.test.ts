import { expect, it } from "vitest";
import { parseReport, financeCsv } from "./finance-report";
it("uses inclusive Muscat calendar dates, refusing invalid filters", () => {
  const range = parseReport({
    from: "2026-12-28",
    to: "2026-12-28",
    method: "CHEQUE",
    queue: "1",
  });
  expect(range?.filter).toMatchObject({
    from: new Date("2026-12-27T20:00:00Z"),
    until: new Date("2026-12-28T20:00:00Z"),
    exceptions: true,
    method: "CHEQUE",
  });
  expect(parseReport({ from: "2026-12-31", to: "2026-12-01" })).toBeNull();
  expect(parseReport({ channel: "unknown" })).toBeNull();
});
it("exports precise amounts and neutralizes multiline formulas", () => {
  const text = financeCsv([
    {
      id: "a",
      orgId: "b",
      kind: "manual",
      channel: "manual",
      workspace: "\n=1+1",
      amount: "9007199254740993",
      currency: "OMR",
      opened: new Date(),
      state: "CONFIRMED",
      confirmed: new Date(),
      credits: "9007199254740993",
      realPayment: 1,
      method: "CASH",
      ledger: "c",
      orderId: null,
      txn: null,
      reference: "@formula",
      cheque: null,
      issues: "",
      lastCheck: null,
    },
  ]);
  expect(text).toContain("9007199254740.993");
  expect(text).toContain("'\n=1+1");
  expect(text).toContain("'@formula");
});
