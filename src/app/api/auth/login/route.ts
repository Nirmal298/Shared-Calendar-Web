import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { buildAuthUrl } from "@/lib/google";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Start the Google OAuth flow.
 * A random `state` is issued and mirrored into a short-lived, HTTP-only cookie;
 * the callback refuses to proceed unless the two match, which blocks CSRF on
 * the sign-in endpoint.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const returnTo = url.searchParams.get("returnTo") ?? "/";
  const timeZone = url.searchParams.get("tz") ?? "";

  const nonce = randomBytes(16).toString("base64url");
  const state = Buffer.from(
    JSON.stringify({ nonce, returnTo, timeZone }),
  ).toString("base64url");

  const response = NextResponse.redirect(buildAuthUrl(state));
  response.cookies.set("sc_oauth_state", nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  return response;
}
