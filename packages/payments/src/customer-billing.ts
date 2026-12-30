import { db, type Prisma } from "@aiwa/db";
import { rechargePackages } from "./online-payments";
import { checkoutOffer } from "./activation";
import { readPaymobConfig } from "./paymob";

// This is the entire public gateway configuration. Keys and integration IDs
// stay inside the server package, including when configuration is incomplete.
export function checkoutOptions(organizationId = "") {
  try {
    const base = readPaymobConfig();
    const offer = base && checkoutOffer(base, organizationId);
    if (!offer) return null;
    const { config } = offer;
    const methods: string[] = [];
    if (config.omanNetId) methods.push("OmanNet");
    if (config.integrationIds.some((id) => String(id) !== config.omanNetId))
      methods.push("Visa", "Mastercard");
    return {
      mode: config.mode,
      methods,
      packages: Object.entries(rechargePackages)
        .filter(([id]) => !offer.pilot || id === "5")
        .map(([id, baisa]) => ({
          id,
          amount: baisa.toString(),
          credits: baisa.toString(),
        })),
    };
  } catch {
    return null;
  }
}

const publicFields = {
  id: true,
  amountBaisa: true,
  creditsGranted: true,
  mode: true,
  status: true,
  method: true,
  createdAt: true,
  paidAt: true,
  expiresAt: true,
} satisfies Prisma.OnlinePaymentSelect;
type HistoryRow = Prisma.OnlinePaymentGetPayload<{
  select: typeof publicFields;
}>;
export function customerPayment(row: HistoryRow, now = new Date()) {
  const status =
    row.status === "PENDING" && row.expiresAt && row.expiresAt <= now
      ? "EXPIRED"
      : row.status;
  return {
    id: row.id,
    status,
    test: row.mode === "test",
    amount: row.amountBaisa.toString(),
    credits: row.creditsGranted.toString(),
    method: row.method,
    createdAt: row.createdAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}
export type CustomerPayment = ReturnType<typeof customerPayment>;
export type CheckoutOptions = NonNullable<ReturnType<typeof checkoutOptions>>;
export const historySize = 8;

export async function customerBilling(
  organizationId: string,
  userId: string,
  selectedId: string | undefined,
  page: number,
) {
  const where = {
    organizationId,
    organization: { ownerUserId: userId, status: "ACTIVE" as const },
  };
  const options = checkoutOptions(organizationId);
  const now = new Date();
  const [rows, selected, active] = await Promise.all([
    db.onlinePayment.findMany({
      where,
      select: publicFields,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * historySize,
      take: historySize + 1,
    }),
    selectedId
      ? db.onlinePayment.findFirst({
          where: { ...where, id: selectedId },
          select: publicFields,
        })
      : null,
    db.onlinePayment.findFirst({
      where: {
        ...where,
        mode: options?.mode,
        OR: [
          { status: { in: ["CREATING", "PROCESSING", "UNKNOWN", "REVIEW"] } },
          {
            status: "PENDING",
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: publicFields,
    }),
  ]);
  return {
    options,
    more: rows.length > historySize,
    rows: rows.slice(0, historySize).map((row) => customerPayment(row, now)),
    selected: selected ? customerPayment(selected, now) : null,
    active: active ? customerPayment(active, now) : null,
  };
}

// Restrict the projection to owner-visible status and movements. Never return
// the provider transaction, evidence, operator identity or internal reasons.
export async function ownerAdjustments(
  organizationId: string,
  userId: string,
  paymentIds: string[],
) {
  const charges = await db.paymentCharge.findMany({
    where: {
      paymentId: { in: paymentIds.slice(0, historySize) },
      payment: {
        organizationId,
        organization: { ownerUserId: userId, status: "ACTIVE" },
      },
    },
    select: {
      paymentId: true,
      funded: true,
      voided: true,
      cases: {
        orderBy: { createdAt: "desc" },
        select: {
          kind: true,
          state: true,
          amountBaisa: true,
          heldCredits: true,
          recoveredCredits: true,
          appliedBaisa: true,
          updatedAt: true,
        },
      },
    },
  });
  return charges.flatMap((c) =>
    c.cases.map((a) => ({
      paymentId: c.paymentId,
      funded: c.funded,
      amount: a.amountBaisa,
      returned: a.appliedBaisa,
      held: a.heldCredits,
      reversed: a.recoveredCredits,
      date: a.updatedAt,
      title:
        a.kind === "DISPUTE"
          ? "Dispute"
          : a.kind === "VOID" || (a.kind === "EXTERNAL" && c.voided)
            ? "Card void"
            : "Refund",
      status:
        (
          {
            CONFIRMED: "Confirmed by Paymob",
            WON: "Resolved in merchant’s favor",
            LOST: "Chargeback confirmed",
            WITHDRAWN: "Withdrawn",
            CANCELLED: "Cancelled",
            FAILED: "Declined",
            BLOCKED: "Stopped before submission",
            REQUESTED: "Under review",
            APPROVED: "Approved",
            PENDING: "Awaiting confirmation",
          } as Record<string, string>
        )[a.state] ?? "Under review",
    })),
  );
}
