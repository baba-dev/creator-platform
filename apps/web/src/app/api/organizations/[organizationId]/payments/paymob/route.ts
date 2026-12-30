import { readPaymobConfig, startOnlinePayment } from "@aiwa/payments";
import { cuidSchema } from "@aiwa/validation";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getRequestSession } from "@/lib/request-auth";
import { hasTrustedMutationOrigin } from "@/lib/request-security";

import { rateLimit } from "@/lib/rate-limit";
const checkoutLimit = rateLimit({
  prefix: "paymob-start",
  max: 6,
  windowMs: 60000,
  failureMode: "closed",
});
const field = z.string().trim().min(1).max(100);
const inputSchema = z.object({
  packageId: z.enum(["5", "10", "25", "50"]),
  idempotencyKey: z.uuid(),
  billing: z.object({
    first_name: field,
    last_name: field,
    phone_number: z.string().regex(/^\+[1-9][0-9]{7,14}$/),
    country: z.string().regex(/^[A-Z]{3}$/),
    city: field,
    state: field,
    street: field,
    building: field,
    apartment: field,
    floor: field,
  }),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ organizationId: string }> },
) {
  if (!hasTrustedMutationOrigin(request))
    return NextResponse.json({ error: "Origin not allowed." }, { status: 403 });
  const session = await getRequestSession(request.headers);
  if (!session)
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 },
    );
  const { organizationId } = await params;
  if (!cuidSchema.safeParse(organizationId).success)
    return NextResponse.json(
      { error: "Organization not found." },
      { status: 404 },
    );
  const blocked = await checkoutLimit.check(session.user.id);
  if (blocked) return blocked;
  const input = inputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return NextResponse.json(
      { error: "Invalid checkout details." },
      { status: 400 },
    );
  try {
    const config = readPaymobConfig();
    if (!config || config.checkoutPaused)
      return NextResponse.json(
        { error: "Online payments unavailable." },
        { status: 503 },
      );
    const result = await startOnlinePayment(config, {
      organizationId,
      userId: session.user.id,
      packageId: input.data.packageId,
      idempotencyKey: input.data.idempotencyKey,
      billing: { ...input.data.billing, email: session.user.email },
    });
    if (result.kind === "paused")
      return NextResponse.json(
        { error: "Online payments unavailable." },
        { status: 503 },
      );
    if (result.kind === "forbidden")
      return NextResponse.json(
        { error: "Organization not found." },
        { status: 404 },
      );
    if (result.kind === "conflict")
      return NextResponse.json(
        { error: "Checkout key conflict." },
        { status: 409 },
      );
    return NextResponse.json(result, {
      status:
        result.kind === "unknown"
          ? 202
          : result.kind === "checkout"
            ? 201
            : 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json(
      { error: "Checkout unavailable." },
      { status: 503 },
    );
  }
}
