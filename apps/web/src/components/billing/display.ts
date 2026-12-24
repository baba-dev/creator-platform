import type { CustomerPayment } from "@aiwa/payments";

export const digits = (n: string | bigint) => BigInt(n).toLocaleString("en-US");
export function money(baisa: string) {
  const n = BigInt(baisa);
  return (
    (n / 1000n).toString() +
    "." +
    (n % 1000n).toString().padStart(3, "0") +
    " OMR"
  );
}
export const dateLabel = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Muscat",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso));
export const labels = {
  CREATING: "Preparing checkout",
  PENDING: "Awaiting confirmation",
  PROCESSING: "Bank processing",
  FAILED: "Declined",
  EXPIRED: "Checkout expired",
  PAID: "Paid",
  TEST_PAID: "Test completed",
  UNKNOWN: "Confirmation delayed",
  REVIEW: "Under review",
} satisfies Record<CustomerPayment["status"], string>;

export function receipt(payment: CustomerPayment, organization: string) {
  if (payment.status !== "PAID" || payment.test || !payment.paidAt) return null;
  return [
    "AIWA CREATORS",
    "Credit purchase receipt",
    "",
    organization,
    "Reference  " + payment.id,
    "Paid  " + dateLabel(payment.paidAt) + " (Muscat)",
    "Method  Paymob · " + (payment.method ?? "Online"),
    "Total  " + money(payment.amount),
    "Credits added  " + digits(payment.credits),
    "",
    "Payment confirmation only. This document is not a tax invoice.",
  ].join("\n");
}
