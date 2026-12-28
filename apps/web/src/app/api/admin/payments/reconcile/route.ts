import { hasPlatformPermission } from "@aiwa/authz";
import {
  requestInquiry,
  inquiryReasons,
  recordFinanceReview,
} from "@aiwa/payments";
import { cuidSchema } from "@aiwa/validation";
import { z } from "zod";
import { getRequestSession } from "@/lib/request-auth";
import { hasTrustedMutationOrigin } from "@/lib/request-security";
import { rateLimit } from "@/lib/rate-limit";

const limit = rateLimit({
  prefix: "finance-reconcile",
  max: 10,
  windowMs: 60000,
  failureMode: "closed",
});
const input = z.union([
  z
    .object({
      id: z.uuid(),
      paymentId: cuidSchema,
      reason: z.enum(inquiryReasons),
    })
    .strict(),
  z
    .object({
      id: z.uuid(),
      paymentId: z.union([cuidSchema, z.string().regex(/^[a-f0-9]{64}$/)]),
      kind: z.enum(["online", "manual", "inbox"]),
      reason: z.enum(["REVIEWED", "ESCALATED"]),
    })
    .strict(),
]);
export async function POST(request: Request) {
  function reply(status: number, message: string) {
    return Response.json(
      { message },
      { status, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (!hasTrustedMutationOrigin(request))
    return reply(403, "Origin not allowed.");
  const session = await getRequestSession(request.headers);
  if (
    !session ||
    !hasPlatformPermission(session.user.platformRole, "payments:manage")
  )
    return reply(403, "Finance access required.");
  const limited = await limit.check(session.user.id);
  if (limited) return limited;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply(400, "Choose a valid reason.");
  try {
    if ("kind" in parsed.data) {
      const saved = await recordFinanceReview({
        ...parsed.data,
        actorId: session.user.id,
      });
      return saved
        ? reply(200, "Recorded in the audit log.")
        : reply(409, "This exception changed. Refresh and check again.");
    }
    const result = await requestInquiry({
      ...parsed.data,
      actorId: session.user.id,
    });
    if (result === "accepted")
      return reply(202, "Inquiry requested. The worker will check Paymob.");
    return reply(
      409,
      result === "busy"
        ? "An inquiry is already queued."
        : "Inquiry unavailable for this payment.",
    );
  } catch {
    return reply(503, "Unable to record the request. Try again.");
  }
}
