import { hasPlatformPermission } from "@aiwa/authz";
import { billingAction, BillingConflict } from "@aiwa/payments";
import { cuidSchema } from "@aiwa/validation";
import { z } from "zod";
import { getRequestSession } from "@/lib/request-auth";
import { hasTrustedMutationOrigin } from "@/lib/request-security";
import { rateLimit } from "@/lib/rate-limit";
const limit = rateLimit({
  prefix: "billing-actions",
  max: 12,
  windowMs: 60000,
  failureMode: "closed",
});
const scope = {
  channel: z.enum(["manual", "online"]),
  paymentId: cuidSchema,
  key: z.uuid(),
  reason: z.enum([
    "HISTORICAL_COPY",
    "OWNER_REQUEST",
    "DELIVERY_FAILURE",
    "RENDER_FAILURE",
  ]),
};
const schema = z.union([
  z.object({ ...scope, action: z.literal("BACKFILL") }).strict(),
  z
    .object({
      ...scope,
      action: z.enum(["RESEND", "RETRY"]),
      recordId: z.uuid(),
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
    !session?.user.twoFactorEnabled ||
    !hasPlatformPermission(session.user.platformRole, "payments:manage")
  )
    return reply(403, "Finance authorization required.");
  const limited = await limit.check(session.user.id);
  if (limited) return limited;
  const data = schema.safeParse(await request.json().catch(() => null));
  if (!data.success) return reply(400, "Check the action and reference.");
  try {
    await billingAction({ ...data.data, actorId: session.user.id });
    return reply(
      200,
      data.data.action === "BACKFILL"
        ? "Records checked. No historical emails sent."
        : "Request queued.",
    );
  } catch (error) {
    return reply(
      409,
      error instanceof BillingConflict
        ? error.message
        : "Refresh and check the current status.",
    );
  }
}
