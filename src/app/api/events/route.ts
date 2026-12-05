import { resolveActor } from "@/lib/actor";
import { env } from "@/lib/env";
import { handleError, ok, errorResponse } from "@/lib/http";
import { createEventSchema, listQuerySchema } from "@/lib/schemas";
import { createEvent, loadWindow, toPublicEvent } from "@/lib/calendar-service";
import { localDayBounds, parseToUtcMillis } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/events?timeMin=&timeMax=&timeZone=
 * Returns every event on the shared calendar in the window, attributed by user.
 * Defaults to a +/- 7 day window around today when no bounds are given.
 */
export async function GET(request: Request) {
  try {
    const actor = await resolveActor(request);
    const url = new URL(request.url);
    const query = listQuerySchema.parse({
      timeMin: url.searchParams.get("timeMin") ?? undefined,
      timeMax: url.searchParams.get("timeMax") ?? undefined,
      timeZone: url.searchParams.get("timeZone") ?? undefined,
    });

    const zone = query.timeZone ?? actor.timeZone ?? env().DEFAULT_TIMEZONE;
    const today = localDayBounds(Date.now(), zone);

    const timeMin = query.timeMin
      ? parseToUtcMillis(query.timeMin, zone)
      : today.startUtc - 7 * 86_400_000;
    const timeMax = query.timeMax
      ? parseToUtcMillis(query.timeMax, zone)
      : today.endUtc + 7 * 86_400_000;

    if (timeMax <= timeMin) {
      return errorResponse("invalid_request", "timeMax must be after timeMin.", 400);
    }

    const { all } = await loadWindow(actor.email, timeMin, timeMax);
    const events = all
      .map((e) => toPublicEvent(e, actor.email, zone))
      .sort((a, b) => a.startUtc - b.startUtc);

    return ok({
      events,
      timeZone: zone,
      window: { timeMin, timeMax },
      fetchedAt: Date.now(),
      viewer: { email: actor.email, name: actor.name },
    });
  } catch (err) {
    return handleError(err);
  }
}

/** POST /api/events — create, rejecting conflicts with alternatives attached. */
export async function POST(request: Request) {
  try {
    const actor = await resolveActor(request);
    const body = createEventSchema.parse(await request.json());

    const result = await createEvent({ actor, source: "web", ...body });

    if (!result.ok) {
      // 409 Conflict carries the full explanation plus clickable alternatives.
      return Response.json(
        {
          error: { code: "slot_conflict", message: result.message },
          conflict: {
            message: result.report.message,
            blockedBy: result.report.blockedBy,
            conflicts: result.report.conflicts.map((c) => ({
              eventId: c.event.id,
              title: c.event.title,
              ownerEmail: c.event.ownerEmail,
              ownerName: c.event.ownerName,
              startUtc: c.event.startUtc,
              endUtc: c.event.endUtc,
              overlapMinutes: c.overlapMinutes,
              crossUser: c.crossUser,
            })),
          },
          suggestions: result.suggestions,
        },
        { status: 409 },
      );
    }

    return ok({ event: result.data }, { status: 201 });
  } catch (err) {
    return handleError(err);
  }
}
