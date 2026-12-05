/**
 * Resolving "who is making this request".
 *
 * Two authentication paths converge on one `Actor`:
 *   1. The web app  -> signed session cookie set after Google Sign-In.
 *   2. The MCP server -> `Authorization: Bearer <user-scoped API key>`.
 *
 * Both end up acting on Google with that specific user's own OAuth grant, so
 * attribution is correct no matter which surface the change came from.
 */
import { createHash } from "node:crypto";
import { env } from "./env";
import { users } from "./db";
import { hashApiKey } from "./crypto";
import { currentUser } from "./session";
import type { Actor } from "./calendar-service";

export class UnauthorizedError extends Error {
  constructor(message = "Authentication required.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/** Pull a bearer token from the Authorization header. */
export function bearerFrom(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

/**
 * Resolve an actor from a user-scoped MCP API key.
 * Only the SHA-256 hash is ever compared, and the lookup is by hash, so a
 * database read never exposes a usable credential.
 */
export async function actorFromApiKey(key: string): Promise<Actor> {
  if (!key.startsWith("mcp_")) {
    throw new UnauthorizedError("Malformed API key.");
  }

  const col = await users();
  const user = await col.findOne({ apiKeyHash: hashApiKey(key) });

  if (!user) {
    throw new UnauthorizedError(
      "That API key is not recognised. Generate a fresh key from the web app's Connect page.",
    );
  }
  if (!user.refreshTokenEnc) {
    throw new UnauthorizedError(
      `${user.email} has not connected a Google account yet. Sign in on the web app once, then retry.`,
    );
  }

  // Best-effort usage stamp; never block the request on it.
  void col.updateOne(
    { email: user.email },
    { $set: { apiKeyLastUsedAt: new Date() } },
  ).catch(() => {});

  return {
    email: user.email,
    name: user.name,
    timeZone: user.timeZone ?? env().DEFAULT_TIMEZONE,
  };
}

/** Actor for a browser request. Throws when signed out. */
export async function requireWebActor(): Promise<Actor> {
  const session = await currentUser();
  if (!session) throw new UnauthorizedError("Sign in with Google to continue.");
  return {
    email: session.email,
    name: session.name,
    timeZone: session.timeZone ?? env().DEFAULT_TIMEZONE,
  };
}

/** Accepts either surface. Bearer token wins when both are present. */
export async function resolveActor(request: Request): Promise<Actor> {
  const bearer = bearerFrom(request);
  if (bearer) return actorFromApiKey(bearer);
  return requireWebActor();
}

/** Opaque, stable identifier for logs that must not contain an email address. */
export function pseudonymise(email: string): string {
  return createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 12);
}
