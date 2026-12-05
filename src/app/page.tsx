import { CalendarApp } from "@/components/CalendarApp";
import { SignIn } from "@/components/SignIn";
import { currentUser } from "@/lib/session";
import { users } from "@/lib/db";
import { colorForEmail } from "@/lib/models";
import { env } from "@/lib/env";
import type { MeDto } from "@/lib/client-api";

export const dynamic = "force-dynamic";

/**
 * The calendar.
 *
 * Deliberately contains no chat interface, assistant sidebar or
 * natural-language input — this surface is a visual calendar and manual
 * scheduling UI only, exactly as the brief requires.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ authError?: string }>;
}) {
  const { authError } = await searchParams;
  const session = await currentUser();

  if (!session) return <SignIn authError={authError} />;

  const col = await users();
  const record = await col.findOne({ email: session.email });
  const e = env();

  const me: MeDto = {
    signedIn: true,
    user: {
      email: session.email,
      name: session.name ?? record?.name,
      picture: session.picture ?? record?.picture,
      timeZone: session.timeZone ?? record?.timeZone ?? e.DEFAULT_TIMEZONE,
      color: colorForEmail(session.email),
    },
    google: {
      connected: Boolean(record?.refreshTokenEnc),
      calendarId: e.SHARED_CALENDAR_ID,
    },
    workingHours: { start: e.WORKDAY_START, end: e.WORKDAY_END },
  };

  return <CalendarApp me={me} />;
}
