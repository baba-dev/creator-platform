import { NextResponse } from "next/server";

export function GET(request: Request) {
  // Never trust, persist, or forward the provider's browser query parameters.
  const response = NextResponse.redirect(
    new URL("/app", process.env.APP_URL ?? request.url),
    303,
  );
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
