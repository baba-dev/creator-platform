import { downloadReceipt } from "@aiwa/payments";
import { cuidSchema } from "@aiwa/validation";
import { z } from "zod";
import { getRequestSession } from "@/lib/request-auth";
import { rateLimit } from "@/lib/rate-limit";

const limit = rateLimit({
  prefix: "receipt-download",
  max: 30,
  windowMs: 60000,
  failureMode: "closed",
});
export async function GET(
  request: Request,
  { params }: { params: Promise<{ organizationId: string; id: string }> },
) {
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  const unavailable = new Response(null, { status: 404, headers });
  const session = await getRequestSession(request.headers);
  const { organizationId, id } = await params;
  if (
    !session ||
    !cuidSchema.safeParse(organizationId).success ||
    !z.uuid().safeParse(id).success
  )
    return unavailable;
  const denied = await limit.check(session.user.id);
  if (denied) return denied;
  const pdf = await downloadReceipt(organizationId, session.user.id, id);
  if (!pdf) return unavailable;
  return new Response(new Uint8Array(pdf), {
    headers: {
      ...headers,
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="Aiwa-' + id + '.pdf"',
    },
  });
}
