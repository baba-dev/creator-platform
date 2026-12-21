import { db } from "@aiwa/db";
import { cuidSchema } from "@aiwa/validation";
import { NextResponse } from "next/server";
import { getRequestSession } from "@/lib/request-auth";

// Never infer success from a redirect, even if the browser presents a signature.
// A path token survives providers that replace the full query string on return.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ paymentId: string }> },
) {
  const { paymentId } = await params;
  const session = await getRequestSession(request.headers);
  const target = new URL("/app", process.env.APP_URL ?? request.url);
  if (cuidSchema.safeParse(paymentId).success) {
    if (!session) {
      target.pathname = "/sign-in";
      target.searchParams.set(
        "returnTo",
        "/api/billing/paymob/return/" + paymentId,
      );
    } else {
      const payment = await db.onlinePayment.findFirst({
        where: {
          id: paymentId,
          organization: { ownerUserId: session.user.id, status: "ACTIVE" },
        },
        select: { organization: { select: { slug: true } } },
      });
      if (payment) {
        target.pathname =
          "/app/" + encodeURIComponent(payment.organization.slug) + "/billing";
        target.searchParams.set("payment", paymentId);
      }
    }
  }
  const response = NextResponse.redirect(target, 303);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
