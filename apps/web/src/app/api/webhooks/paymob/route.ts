import {
  readPaymobConfig,
  settleOnlinePayment,
  verifyPaymobTransaction,
} from "@aiwa/payments";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const config = readPaymobConfig();
    if (!config)
      return NextResponse.json({ error: "Unavailable." }, { status: 503 });
    const signature = new URL(request.url).searchParams.get("hmac") ?? "";
    if (!/^[a-fA-F0-9]{128}$/.test(signature))
      return NextResponse.json(
        { error: "Invalid signature." },
        { status: 401 },
      );
    // Stream with a hard cap, including requests without Content-Length.
    const reader = request.body?.getReader();
    if (!reader)
      return NextResponse.json({ error: "Invalid body." }, { status: 400 });
    const decoder = new TextDecoder();
    let body = "";
    let size = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 262_144) {
        await reader.cancel();
        return NextResponse.json(
          { error: "Payload too large." },
          { status: 413 },
        );
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      return NextResponse.json({ error: "Invalid body." }, { status: 400 });
    }
    const event = verifyPaymobTransaction(data, signature, config.hmacSecret);
    if (!event)
      return NextResponse.json({ error: "Invalid callback." }, { status: 401 });
    const result = await settleOnlinePayment(config, event);
    // Do not acknowledge a payment we cannot correlate; reconciliation is
    // required if the provider never retries delivery.
    if (result === "unmatched")
      return NextResponse.json(
        { error: "Payment not available." },
        { status: 503 },
      );
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "Processing unavailable." },
      { status: 503 },
    );
  }
}
