import { resolveActor } from "@/lib/actor";
import { handleError, ok } from "@/lib/http";
import { updateEventSchema } from "@/lib/schemas";
import { deleteEvent, updateEvent } from "@/lib/calendar-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/events/:id — edit, re-running conflict detection on time moves. */
export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const actor = await resolveActor(request);
    const { id } = await ctx.params;
    const body = updateEventSchema.parse(await request.json());

    const result = await updateEvent({ actor, eventId: id, source: "web", ...body });

    if (!result.ok) {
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

    return ok({ event: result.data });
  } catch (err) {
    return handleError(err);
  }
}

/** DELETE /api/events/:id */
export async function DELETE(request: Request, ctx: Ctx) {
  try {
    const actor = await resolveActor(request);
    const { id } = await ctx.params;
    const result = await deleteEvent(actor, id, "web");
    return ok({ deleted: true, ...result });
  } catch (err) {
    return handleError(err);
  }
}
