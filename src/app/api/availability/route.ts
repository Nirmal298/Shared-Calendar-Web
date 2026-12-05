import { resolveActor } from "@/lib/actor";
import { handleError, ok } from "@/lib/http";
import { availabilitySchema } from "@/lib/schemas";
import { checkSlot, conflictMessage } from "@/lib/calendar-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/availability
 *
 * Read-only conflict pre-flight. The frontend calls this while the user is
 * still typing in the event modal, which is what produces the "real-time"
 * conflict warning before anything is written to Google.
 */
export async function POST(request: Request) {
  try {
    const actor = await resolveActor(request);
    const body = availabilitySchema.parse(await request.json());

    const { report, suggestions } = await checkSlot({ actor, ...body });

    return ok({
      available: !report.hasConflict,
      message: conflictMessage(report, suggestions, body.timeZone),
      conflict: report.hasConflict
        ? {
            message: report.message,
            blockedBy: report.blockedBy,
            conflicts: report.conflicts.map((c) => ({
              eventId: c.event.id,
              title: c.event.title,
              ownerEmail: c.event.ownerEmail,
              ownerName: c.event.ownerName,
              startUtc: c.event.startUtc,
              endUtc: c.event.endUtc,
              overlapMinutes: c.overlapMinutes,
              crossUser: c.crossUser,
            })),
          }
        : null,
      suggestions,
    });
  } catch (err) {
    return handleError(err);
  }
}
