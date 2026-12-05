/**
 * Google Calendar integration.
 *
 * Each user acts on the shared calendar with their OWN OAuth credentials. That
 * is deliberate: Google then records them as the event's creator, so ownership
 * is attributable at the calendar level and not only inside our database. It
 * also means no account password or token is ever shared between users.
 */
import { google, type calendar_v3 } from "googleapis";
import { OAuth2Client } from "google-auth-library";
import { env, redirectUri } from "./env";
import { decrypt, encrypt } from "./crypto";
import { users } from "./db";

export const GOOGLE_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
];

export class GoogleAuthError extends Error {
  constructor(message: string, readonly needsReauth = false) {
    super(message);
    this.name = "GoogleAuthError";
  }
}

export function oauthClient(): OAuth2Client {
  const e = env();
  return new google.auth.OAuth2(
    e.GOOGLE_CLIENT_ID,
    e.GOOGLE_CLIENT_SECRET,
    redirectUri(),
  );
}

/**
 * Consent URL.
 * `access_type: offline` + `prompt: consent` are both required: without them
 * Google returns a refresh token only on a user's very first authorisation,
 * and every later sign-in silently yields none — which then breaks background
 * MCP calls days later. Forcing the consent screen keeps that deterministic.
 */
export function buildAuthUrl(state: string): string {
  return oauthClient().generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: GOOGLE_SCOPES,
    state,
  });
}

export async function exchangeCodeForTokens(code: string) {
  const client = oauthClient();
  const { tokens } = await client.getToken(code);
  if (!tokens.access_token) {
    throw new GoogleAuthError("Google did not return an access token.");
  }
  return tokens;
}

/** Read the signed-in identity straight from the id_token / userinfo. */
export async function fetchUserInfo(accessToken: string) {
  const client = oauthClient();
  client.setCredentials({ access_token: accessToken });
  const oauth2 = google.oauth2({ version: "v2", auth: client });
  const { data } = await oauth2.userinfo.get();

  if (!data.email) {
    throw new GoogleAuthError("Google profile did not include an email address.");
  }
  return {
    email: data.email,
    name: data.name ?? undefined,
    picture: data.picture ?? undefined,
  };
}

export async function storeRefreshToken(
  email: string,
  refreshToken: string,
): Promise<void> {
  const col = await users();
  await col.updateOne(
    { email },
    { $set: { refreshTokenEnc: encrypt(refreshToken), updatedAt: new Date() } },
  );
}

/**
 * An OAuth client authorised as `email`, refreshed on demand.
 *
 * google-auth-library refreshes the access token automatically when it has a
 * refresh token, so we only persist a rotated refresh token if Google issues
 * one. Google normally does NOT rotate, which is why the stored value stays
 * valid for months.
 */
export async function clientForUser(email: string): Promise<OAuth2Client> {
  const col = await users();
  const user = await col.findOne({ email });

  if (!user?.refreshTokenEnc) {
    throw new GoogleAuthError(
      `No Google authorisation stored for ${email}. Sign in on the web app once to connect the account.`,
      true,
    );
  }

  let refreshToken: string;
  try {
    refreshToken = decrypt(user.refreshTokenEnc);
  } catch {
    throw new GoogleAuthError(
      `Stored Google credentials for ${email} could not be decrypted. ` +
        `TOKEN_ENCRYPTION_KEY may have changed; the user must sign in again.`,
      true,
    );
  }

  const client = oauthClient();
  client.setCredentials({ refresh_token: refreshToken });

  client.on("tokens", (tokens) => {
    if (tokens.refresh_token) {
      void storeRefreshToken(email, tokens.refresh_token);
    }
  });

  return client;
}

export async function calendarForUser(email: string): Promise<calendar_v3.Calendar> {
  const auth = await clientForUser(email);
  return google.calendar({ version: "v3", auth });
}

/** Normalise a Google API failure into something a user or agent can act on. */
export function describeGoogleError(err: unknown): {
  status: number;
  message: string;
  needsReauth: boolean;
} {
  if (err instanceof GoogleAuthError) {
    return { status: err.needsReauth ? 401 : 502, message: err.message, needsReauth: err.needsReauth };
  }

  const anyErr = err as { code?: number; status?: number; message?: string; errors?: { reason?: string }[] };
  const status = anyErr?.code ?? anyErr?.status ?? 502;
  const reason = anyErr?.errors?.[0]?.reason;

  if (status === 401 || reason === "authError" || reason === "invalid_grant") {
    return {
      status: 401,
      message:
        "Google rejected the stored authorisation. The user needs to sign in again to reconnect their calendar.",
      needsReauth: true,
    };
  }
  if (status === 403 && reason === "rateLimitExceeded") {
    return { status: 429, message: "Google Calendar rate limit reached. Retry shortly.", needsReauth: false };
  }
  if (status === 404) {
    return { status: 404, message: "That event no longer exists on the shared calendar.", needsReauth: false };
  }
  if (status === 403) {
    return {
      status: 403,
      message:
        "This account does not have permission to change events on the shared calendar. " +
        "Confirm the calendar is shared with it using 'Make changes to events'.",
      needsReauth: false,
    };
  }

  return {
    status: typeof status === "number" && status >= 400 && status < 600 ? status : 502,
    message: anyErr?.message ?? "Unexpected Google Calendar error.",
    needsReauth: false,
  };
}
