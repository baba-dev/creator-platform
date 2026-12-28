import { hasPlatformPermission } from "@aiwa/authz";
import {
  actions,
  caseKinds,
  reasons,
  managePaymentCase,
  recordManualRepayment,
  CaseConflict,
} from "@aiwa/payments";
import { cuidSchema } from "@aiwa/validation";
import { z } from "zod";
import { getRequestSession } from "@/lib/request-auth";
import { hasTrustedMutationOrigin } from "@/lib/request-security";
import { rateLimit } from "@/lib/rate-limit";

const limit = rateLimit({
  prefix: "payment-cases",
  max: 20,
  windowMs: 60000,
  failureMode: "closed",
});
const scope = {
  key: z.uuid(),
  paymentId: cuidSchema,
  transactionId: z.string().regex(/^[1-9]\d{0,15}$/),
};
const reference = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,79}$/);
const deadline = z.iso.datetime().optional();
const body = z.union([
  z
    .object({
      key: scope.key,
      paymentId: scope.paymentId,
      action: z.literal("MANUAL_REPAID"),
      reference,
    })
    .strict(),
  z
    .object({
      ...scope,
      action: z.literal("OPEN"),
      kind: z.enum(caseKinds),
      basis: z.enum(reasons),
      amount: z.string().regex(/^[1-9]\d{0,11}$/),
      reference,
      fee: z
        .string()
        .regex(/^\d{1,12}$/)
        .optional(),
      deadline,
    })
    .strict(),
  z
    .object({
      ...scope,
      action: z.enum(actions),
      caseId: cuidSchema.optional(),
      version: z.number().int().positive().optional(),
      evidence: reference.optional(),
      assignee: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,100}$/)
        .optional(),
      deadline,
    })
    .strict(),
]);
export async function POST(request: Request) {
  const reply = (status: number, message: string) =>
    Response.json(
      { message },
      { status, headers: { "Cache-Control": "private, no-store" } },
    );
  if (!hasTrustedMutationOrigin(request))
    return reply(403, "Origin not allowed.");
  const session = await getRequestSession(request.headers);
  if (
    !session ||
    !hasPlatformPermission(session.user.platformRole, "payments:request-return")
  )
    return reply(403, "Finance authorization required.");
  const limited = await limit.check(session.user.id);
  if (limited) return limited;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return reply(
      400,
      "Check the amount, dates and reference. Use 3–80 letters, numbers, dots, underscores or dashes for references.",
    );
  const { action } = parsed.data;
  if (
    [
      "APPROVE",
      "WON",
      "LOST",
      "WITHDRAWN",
      "REOPEN",
      "WRITE_OFF",
      "CLEAR_REVIEW",
    ].includes(action) &&
    !hasPlatformPermission(session.user.platformRole, "payments:approve-return")
  )
    return reply(403, "Approval permission required.");
  try {
    if (parsed.data.action === "MANUAL_REPAID")
      await recordManualRepayment({ ...parsed.data, actorId: session.user.id });
    else await managePaymentCase({ ...parsed.data, actorId: session.user.id });
    return reply(
      200,
      action === "CHECK"
        ? "Verification queued. Refresh after the next worker check."
        : "Case updated.",
    );
  } catch (error) {
    if (error instanceof CaseConflict) return reply(409, error.message);
    return reply(
      409,
      "Unable to apply this change. Check the reference and refresh the case.",
    );
  }
}
