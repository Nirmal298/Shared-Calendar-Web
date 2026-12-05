import { currentUser } from "@/lib/session";
import { users } from "@/lib/db";
import { handleError, ok } from "@/lib/http";
import { colorForEmail } from "@/lib/models";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/me — session state for the frontend shell. */
export async function GET() {
  try {
    const session = await currentUser();
    if (!session) return ok({ signedIn: false });

    const col = await users();
    const record = await col.findOne({ email: session.email });

    return ok({
      signedIn: true,
      user: {
        email: session.email,
        name: session.name ?? record?.name,
        picture: session.picture ?? record?.picture,
        timeZone: session.timeZone ?? record?.timeZone ?? env().DEFAULT_TIMEZONE,
        color: colorForEmail(session.email),
      },
      google: {
        connected: Boolean(record?.refreshTokenEnc),
        calendarId: env().SHARED_CALENDAR_ID,
      },
      mcp: {
        hasKey: Boolean(record?.apiKeyHash),
        keyCreatedAt: record?.apiKeyCreatedAt ?? null,
        keyLastUsedAt: record?.apiKeyLastUsedAt ?? null,
        endpoint: `${env().APP_BASE_URL.replace(/\/$/, "")}/api/mcp`,
      },
      workingHours: {
        start: env().WORKDAY_START,
        end: env().WORKDAY_END,
      },
    });
  } catch (err) {
    return handleError(err);
  }
}
