import { NextResponse } from "next/server";
import {
  exchangeCodeForTokens,
  fetchUserInfo,
  storeRefreshToken,
} from "@/lib/google";
import { upsertUser } from "@/lib/calendar-service";
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function fail(reason: string) {
  const to = new URL("/", env().APP_BASE_URL);
  to.searchParams.set("authError", reason);
  return NextResponse.redirect(to);
}

export async function GET(request: Request) {
  const url = new URL(request.url);

  const error = url.searchParams.get("error");
  if (error) return fail(error === "access_denied" ? "You declined the Google permission request." : error);

  const code = url.searchParams.get("code");
  const rawState = url.searchParams.get("state");
  if (!code || !rawState) return fail("Google did not return an authorisation code.");

  let state: { nonce?: string; returnTo?: string; timeZone?: string };
  try {
    state = JSON.parse(Buffer.from(rawState, "base64url").toString("utf8"));
  } catch {
    return fail("The sign-in request was malformed.");
  }

  const expected = request.headers
    .get("cookie")
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith("sc_oauth_state="))
    ?.split("=")[1];

  if (!expected || !state.nonce || expected !== state.nonce) {
    return fail("Sign-in state did not match. Please try again.");
  }

  try {
    const tokens = await exchangeCodeForTokens(code);
    const profile = await fetchUserInfo(tokens.access_token!);

    await upsertUser({ ...profile, timeZone: state.timeZone || undefined });

    if (tokens.refresh_token) {
      await storeRefreshToken(profile.email, tokens.refresh_token);
    }
    // If Google returned no refresh token the user has an older grant; the one
    // already stored stays valid, which is why `prompt: consent` is forced.

    const token = await createSessionToken({
      email: profile.email,
      name: profile.name,
      picture: profile.picture,
      timeZone: state.timeZone || undefined,
    });

    const destination = new URL(
      state.returnTo?.startsWith("/") ? state.returnTo : "/",
      env().APP_BASE_URL,
    );

    const response = NextResponse.redirect(destination);
    response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    response.cookies.set("sc_oauth_state", "", { path: "/", maxAge: 0 });
    return response;
  } catch (err) {
    console.error("[auth/callback]", err);
    return fail("Could not complete Google sign-in. Check the OAuth configuration.");
  }
}
