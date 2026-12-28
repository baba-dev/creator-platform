import type { FinanceRow, FinanceFilter } from "@aiwa/payments";
import { z } from "zod";
import { escapeCsvCell } from "./csv";
import { formatBaisa, formatMuscatCsvTimestamp } from "./format-baisa";

export const states = [
  "CREATING",
  "PENDING",
  "PROCESSING",
  "PAID",
  "TEST_PAID",
  "FAILED",
  "EXPIRED",
  "UNKNOWN",
  "REVIEW",
  "UNMATCHED",
  "DRAFT",
  "CONFIRMED",
  "REJECTED",
  "REVERSED",
] as const;
export const methods = ["Card", "OmanNet", "CASH", "CHEQUE"] as const;
const schema = z
  .object({
    q: z.string().trim().max(100).optional(),
    channel: z.enum(["live", "test", "manual"]).optional(),
    method: z.enum(methods).optional(),
    status: z.enum(states).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    queue: z.literal("1").optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to);
export function parseReport(
  params: Record<string, string | string[] | undefined>,
) {
  const result = schema.safeParse(
    Object.fromEntries(Object.entries(params).filter(([, v]) => !!v)),
  );
  if (!result.success) return null;
  const { page, queue, from, to, ...rest } = result.data;
  const start = (day: string) => new Date(day + "T00:00:00+04:00");
  const filter: FinanceFilter = {
    ...rest,
    exceptions: queue === "1",
    from: from ? start(from) : undefined,
    until: to ? new Date(+start(to) + 86400000) : undefined,
  };
  return { page, filter, values: result.data };
}
export const exportLimit = 10000;
export function financeCsv(rows: FinanceRow[]) {
  const lines = [
    [
      "Opened (Muscat)",
      "Confirmed (Muscat)",
      "Source",
      "Mode",
      "Payment ID",
      "Workspace",
      "Method",
      "Status",
      "Currency",
      "Amount (minor units)",
      "Recognized OMR",
      "Credits issued",
      "Credits outstanding after reversals",
      "Ledger ID",
      "Order",
      "Transaction",
      "Reference / callback outcome",
      "Cheque",
      "Latest inquiry",
      "Exceptions",
    ].join(","),
  ];
  for (const r of rows) {
    lines.push(
      [
        formatMuscatCsvTimestamp(r.opened),
        r.confirmed ? formatMuscatCsvTimestamp(r.confirmed) : null,
        r.kind,
        r.channel,
        r.id,
        r.workspace,
        r.method,
        r.state,
        r.currency,
        r.amount,
        r.realPayment
          ? formatBaisa(BigInt(r.amount)).replaceAll(",", "").split(" ")[0]
          : "0.000",
        r.credits,
        r.realPayment ? r.credits : "0",
        r.ledger,
        r.orderId,
        r.txn,
        r.reference,
        r.cheque,
        r.lastCheck,
        r.issues,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return "\ufeff" + lines.join("\r\n") + "\r\n";
}
