import { it, expect } from "vitest";
import { receiptPdf } from "../src/billing-pdf";
import type { BillingRecord } from "@aiwa/payments";
it("renders a single A4 sheet from embedded type and a mixed-direction workspace name", async () => {
  const date = new Date("2026-12-29T03:30:00Z");
  const row: BillingRecord = {
    id: "93acd873-ad76-430a-a322-e4a33218b5fc",
    sourceKey: "internal-only",
    channel: "online",
    organizationId: "o",
    paymentId: "p",
    caseId: null,
    originalId: null,
    workspace: "Studio Oman شركة مسقط 45".repeat(6),
    kind: "PURCHASE",
    issuer: "Aiwa Creators",
    method: "Card",
    historical: false,
    effectiveAt: date,
    issuedAt: date,
    amountBaisa: 10000n,
    creditChange: 10000n,
    holdChange: 0n,
    funded: true,
    version: 1,
  };
  const pdf = await receiptPdf(row);
  const raw = pdf.toString("latin1");
  expect(raw.startsWith("%PDF-")).toBe(true);
  expect(raw).toContain("/Count 1");
  expect(raw).toContain("/FontFile2");
  expect(raw).not.toContain("internal-only");
  expect(raw).not.toContain("/URI ");
  await expect(receiptPdf({ ...row, version: 2 })).rejects.toThrow();
}, 15000);
