/**
 * Consistent HTTP shapes for every API route, so the frontend and the MCP
 * server can both rely on one error contract.
 */
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { UnauthorizedError } from "./actor";
import { CalendarServiceError } from "./calendar-service";
import { GoogleAuthError, describeGoogleError } from "./google";
import { TimeError } from "./time";

export interface ApiError {
  error: { code: string; message: string; needsReauth?: boolean; details?: unknown };
}

export function ok<T>(data: T, init?: ResponseInit) {
  return NextResponse.json(data, { status: 200, ...init });
}

export function errorResponse(
  code: string,
  message: string,
  status: number,
  extra?: Record<string, unknown>,
) {
  return NextResponse.json<ApiError>(
    { error: { code, message, ...extra } },
    { status },
  );
}

/** Translate any thrown value into a predictable JSON error response. */
export function handleError(err: unknown) {
  if (err instanceof UnauthorizedError) {
    return errorResponse("unauthorized", err.message, 401);
  }
  if (err instanceof ZodError) {
    return errorResponse("invalid_request", "The request body is not valid.", 422, {
      details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  if (err instanceof TimeError) {
    return errorResponse("invalid_time", err.message, 400);
  }
  if (err instanceof CalendarServiceError) {
    return errorResponse("calendar_error", err.message, err.status);
  }
  if (err instanceof GoogleAuthError) {
    const d = describeGoogleError(err);
    return errorResponse("google_auth", d.message, d.status, { needsReauth: d.needsReauth });
  }

  // Anything from googleapis arrives as a plain object with a numeric code.
  const maybeGoogle = err as { code?: number; errors?: unknown };
  if (typeof maybeGoogle?.code === "number" && maybeGoogle.code >= 400) {
    const d = describeGoogleError(err);
    return errorResponse("google_api", d.message, d.status, { needsReauth: d.needsReauth });
  }

  console.error("[api] unhandled", err);
  const message =
    err instanceof Error && err.message.startsWith("Invalid or missing environment")
      ? err.message
      : "Something went wrong handling that request.";
  return errorResponse("internal_error", message, 500);
}
