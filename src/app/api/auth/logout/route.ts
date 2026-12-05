import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/session";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return response;
}

export async function GET() {
  const response = NextResponse.redirect(new URL("/", env().APP_BASE_URL));
  response.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return response;
}
