/**
 * MCP tool definitions and handlers.
 *
 * Every tool runs through the exact same `calendar-service` functions the
 * website uses, so conflict rules, attribution and audit logging are identical
 * whether a human clicked a button or spoke a sentence to Claude.
 */
import { DateTime } from "luxon";
import { z } from "zod";
import { env, workingHoursFromEnv } from "@/lib/env";
import {
  type Actor,
  checkSlot,
  conflictMessage,
  createEvent,
  deleteEvent,
  loadWindow,
  updateEvent,
} from "@/lib/calendar-service";
import { formatRangeForHumans, localDayBounds, parseToUtcMillis } from "@/lib/time";
import { type ToolResult, errorResult, textResult } from "./protocol";

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, actor: Actor) => Promise<ToolResult>;
}

const zoneOf = (actor: Actor, explicit?: unknown) =>
  (typeof explicit === "string" && explicit) || actor.timeZone || env().DEFAULT_TIMEZONE;

/* ------------------------------ schemas ---------------------------------- */

const listArgs = z.object({
  timeMin: z.string().optional(),
  timeMax: z.string().optional(),
  timeZone: z.string().optional(),
});

const findArgs = z.object({
  query: z.string().min(1),
  timeMin: z.string().optional(),
  timeMax: z.string().optional(),
  timeZone: z.string().optional(),
});

const checkArgs = z.object({
  startIso: z.string(),
  endIso: z.string(),
  timeZone: z.string().optional(),
  ignoreEventId: z.string().optional(),
});

const createArgs = z.object({
  title: z.string().min(1),
  startIso: z.string(),
  endIso: z.string(),
  timeZone: z.string().optional(),
  description: z.string().optional(),
  force: z.boolean().optional(),
});

const updateArgs = z.object({
  eventId: z.string().min(1),
  title: z.string().optional(),
  startIso: z.string().optional(),
  endIso: z.string().optional(),
  timeZone: z.string().optional(),
  description: z.string().optional(),
  force: z.boolean().optional(),
});

const deleteArgs = z.object({ eventId: z.string().min(1) });

/* ------------------------------ helpers ---------------------------------- */

function renderEventLine(
  e: { id: string; title: string; startUtc: number; endUtc: number; ownerEmail: string; ownerName?: string; allDay: boolean },
  zone: string,
  viewerEmail: string,
): string {
  const who =
    e.ownerEmail.toLowerCase() === viewerEmail.toLowerCase()
      ? "you"
      : e.ownerName?.trim() || e.ownerEmail;
  const when = e.allDay
    ? `all day on ${DateTime.fromMillis(e.startUtc, { zone }).toFormat("ccc, d LLL yyyy")}`
    : formatRangeForHumans({ startUtc: e.startUtc, endUtc: e.endUtc }, zone);
  return `• "${e.title}" — ${when} — booked by ${who} [id: ${e.id}]`;
}

function defaultWindow(zone: string, timeMin?: string, timeMax?: string) {
  const today = localDayBounds(Date.now(), zone);
  return {
    min: timeMin ? parseToUtcMillis(timeMin, zone) : today.startUtc,
    max: timeMax ? parseToUtcMillis(timeMax, zone) : today.endUtc + 7 * 86_400_000,
  };
}

/* ------------------------------- tools ----------------------------------- */

export const TOOLS: ToolDefinition[] = [
  {
    name: "get_current_time",
    title: "Get the current time",
    description:
      "Return the current date and time in the user's time zone, plus the configured working hours. " +
      "ALWAYS call this first when the user says a relative time such as 'today', 'tomorrow', 'this afternoon' or 'next Monday', " +
      "so that relative dates are resolved against the real clock rather than guessed.",
    inputSchema: {
      type: "object",
      properties: {
        timeZone: { type: "string", description: "IANA zone, e.g. Asia/Kolkata. Defaults to the user's own." },
      },
    },
    async handler(args, actor) {
      const zone = zoneOf(actor, args.timeZone);
      const now = DateTime.now().setZone(zone);
      const wh = workingHoursFromEnv();

      return textResult(
        `Current time for ${actor.email}: ${now.toFormat("cccc, d LLLL yyyy 'at' h:mm a ZZZZ")} (${zone}).\n` +
          `Today is ${now.toISODate()}. Tomorrow is ${now.plus({ days: 1 }).toISODate()}.\n` +
          `Bookable working hours: ${wh.start}–${wh.end} local time.`,
        {
          nowIso: now.toISO(),
          timeZone: zone,
          today: now.toISODate(),
          tomorrow: now.plus({ days: 1 }).toISODate(),
          workingHours: wh,
        },
      );
    },
  },

  {
    name: "list_events",
    title: "List events on the shared calendar",
    description:
      "List every event on the shared team calendar within a time window, showing who booked each one. " +
      "Defaults to today through the next 7 days. Use this to answer 'what's on the calendar' questions " +
      "and to find an event's id before editing or deleting it.",
    inputSchema: {
      type: "object",
      properties: {
        timeMin: { type: "string", description: "ISO 8601 start of the window." },
        timeMax: { type: "string", description: "ISO 8601 end of the window." },
        timeZone: { type: "string", description: "IANA zone for interpretation and display." },
      },
    },
    async handler(rawArgs, actor) {
      const args = listArgs.parse(rawArgs);
      const zone = zoneOf(actor, args.timeZone);
      const { min, max } = defaultWindow(zone, args.timeMin, args.timeMax);

      const { all } = await loadWindow(actor.email, min, max);
      if (all.length === 0) {
        return textResult("The shared calendar has no events in that window.", { events: [] });
      }

      const sorted = [...all].sort((a, b) => a.startUtc - b.startUtc);
      return textResult(
        `${sorted.length} event${sorted.length === 1 ? "" : "s"} on the shared calendar (times in ${zone}):\n` +
          sorted.map((e) => renderEventLine(e, zone, actor.email)).join("\n"),
        {
          timeZone: zone,
          events: sorted.map((e) => ({
            id: e.id, title: e.title, startUtc: e.startUtc, endUtc: e.endUtc,
            ownerEmail: e.ownerEmail, ownerName: e.ownerName, allDay: e.allDay,
          })),
        },
      );
    },
  },

  {
    name: "find_event",
    title: "Find an event by name",
    description:
      "Find events whose title loosely matches a phrase, so a spoken instruction like " +
      "'move my architecture review' can be resolved to a concrete event id. " +
      "Searches today through the next 7 days unless a window is given. " +
      "If several events match, ask the user which one they mean before changing anything.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words from the event title, e.g. 'design sync'." },
        timeMin: { type: "string" },
        timeMax: { type: "string" },
        timeZone: { type: "string" },
      },
      required: ["query"],
    },
    async handler(rawArgs, actor) {
      const args = findArgs.parse(rawArgs);
      const zone = zoneOf(actor, args.timeZone);
      const { min, max } = defaultWindow(zone, args.timeMin, args.timeMax);

      const { all } = await loadWindow(actor.email, min, max);
      const needles = args.query.toLowerCase().split(/\s+/).filter(Boolean);

      const scored = all
        .map((e) => {
          const hay = e.title.toLowerCase();
          const hits = needles.filter((n) => hay.includes(n)).length;
          return { e, score: hits / needles.length };
        })
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score || a.e.startUtc - b.e.startUtc);

      if (scored.length === 0) {
        return textResult(
          `No event matching "${args.query}" was found on the shared calendar in that window. ` +
            `Try list_events to see what is actually scheduled.`,
          { matches: [] },
        );
      }

      return textResult(
        `${scored.length} possible match${scored.length === 1 ? "" : "es"} for "${args.query}" (times in ${zone}):\n` +
          scored.map((s) => renderEventLine(s.e, zone, actor.email)).join("\n"),
        {
          timeZone: zone,
          matches: scored.map((s) => ({
            id: s.e.id, title: s.e.title, startUtc: s.e.startUtc, endUtc: s.e.endUtc,
            ownerEmail: s.e.ownerEmail, ownerName: s.e.ownerName, confidence: s.score,
          })),
        },
      );
    },
  },

  {
    name: "check_availability",
    title: "Check whether a time slot is free",
    description:
      "Check a proposed time against every booking on the shared calendar WITHOUT creating anything. " +
      "Returns who holds any overlapping slot and at least two alternative free slots within working hours. " +
      "Back-to-back bookings (one ending exactly as another starts) are not conflicts.",
    inputSchema: {
      type: "object",
      properties: {
        startIso: { type: "string", description: "ISO 8601 start, e.g. 2026-06-10T15:00:00" },
        endIso: { type: "string", description: "ISO 8601 end." },
        timeZone: { type: "string", description: "IANA zone the times are expressed in." },
        ignoreEventId: { type: "string", description: "Event id to exclude (when rescheduling it)." },
      },
      required: ["startIso", "endIso"],
    },
    async handler(rawArgs, actor) {
      const args = checkArgs.parse(rawArgs);
      const timeZone = zoneOf(actor, args.timeZone);

      const { report, suggestions } = await checkSlot({
        actor,
        startIso: args.startIso,
        endIso: args.endIso,
        timeZone,
        ignoreEventId: args.ignoreEventId,
      });

      if (!report.hasConflict) {
        return textResult(`That slot is free on the shared calendar.`, { available: true });
      }

      return textResult(conflictMessage(report, suggestions, timeZone), {
        available: false,
        blockedBy: report.blockedBy,
        suggestions: suggestions.map((s) => ({
          startIso: s.startIso, endIso: s.endIso, label: s.label,
        })),
      });
    },
  },

  {
    name: "create_event",
    title: "Add an event to the shared calendar",
    description:
      "Create an event on the shared Google Calendar, attributed to the signed-in user. " +
      "Conflict detection runs automatically: if the slot overlaps another user's booking the event is NOT created, " +
      "and you receive the name of whoever holds the slot plus alternative free times. " +
      "Relay those alternatives to the user and call this tool again with their chosen time. " +
      "Only set force=true if the user explicitly insists on double-booking after being told about the clash.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Event title, e.g. 'Design sync'." },
        startIso: { type: "string", description: "ISO 8601 start, e.g. 2026-06-10T15:00:00" },
        endIso: { type: "string", description: "ISO 8601 end." },
        timeZone: { type: "string", description: "IANA zone, e.g. Asia/Kolkata." },
        description: { type: "string" },
        force: { type: "boolean", description: "Book despite a conflict. Requires explicit user consent." },
      },
      required: ["title", "startIso", "endIso"],
    },
    async handler(rawArgs, actor) {
      const args = createArgs.parse(rawArgs);
      const timeZone = zoneOf(actor, args.timeZone);

      const result = await createEvent({
        actor, source: "mcp", timeZone,
        title: args.title, startIso: args.startIso, endIso: args.endIso,
        description: args.description, force: args.force ?? false,
      });

      if (!result.ok) {
        return textResult(
          `I could not book that — it would double-book the shared calendar.\n${result.message}\n` +
            `Ask the user which alternative they want, then call create_event again with that time.`,
          {
            created: false,
            conflict: true,
            blockedBy: result.report.blockedBy,
            suggestions: result.suggestions.map((s) => ({
              startIso: s.startIso, endIso: s.endIso, label: s.label,
            })),
          },
        );
      }

      const e = result.data;
      return textResult(
        `Booked "${e.title}" for ${formatRangeForHumans({ startUtc: e.startUtc, endUtc: e.endUtc }, timeZone)}. ` +
          `It is now on the shared Google Calendar, attributed to ${actor.email}.`,
        { created: true, event: { id: e.id, title: e.title, startIso: e.startIso, endIso: e.endIso } },
      );
    },
  },

  {
    name: "update_event",
    title: "Edit or reschedule an event",
    description:
      "Change an existing event's title, time or description. Use find_event first to get the event id. " +
      "Moving an event re-runs conflict detection against every other booking; if the new time clashes " +
      "the event is left untouched and alternative slots are returned for the user to choose from. " +
      "Relay those alternatives and call this tool again with the time the user picks. " +
      "Only set force=true if the user explicitly insists on overlapping after being told about the clash.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string", description: "Google event id, from find_event or list_events." },
        title: { type: "string" },
        startIso: { type: "string", description: "New ISO 8601 start. Send with endIso." },
        endIso: { type: "string", description: "New ISO 8601 end." },
        timeZone: { type: "string" },
        description: { type: "string" },
        force: { type: "boolean", description: "Move despite a conflict. Requires explicit user consent." },
      },
      required: ["eventId"],
    },
    async handler(rawArgs, actor) {
      const args = updateArgs.parse(rawArgs);

      if ((args.startIso && !args.endIso) || (!args.startIso && args.endIso)) {
        return errorResult(
          "Provide both startIso and endIso when moving an event, so its duration is unambiguous.",
        );
      }

      const result = await updateEvent({
        actor, source: "mcp", eventId: args.eventId,
        title: args.title, startIso: args.startIso, endIso: args.endIso,
        timeZone: args.timeZone, description: args.description, force: args.force ?? false,
      });

      if (!result.ok) {
        return textResult(
          `I did not move that event — the new time would clash.\n${result.message}\n` +
            `Offer the user these alternatives and call update_event again with their choice.`,
          {
            updated: false,
            conflict: true,
            blockedBy: result.report.blockedBy,
            suggestions: result.suggestions.map((s) => ({
              startIso: s.startIso, endIso: s.endIso, label: s.label,
            })),
          },
        );
      }

      const e = result.data;
      const zone = zoneOf(actor, args.timeZone);
      return textResult(
        `Updated "${e.title}" — it now runs ${formatRangeForHumans({ startUtc: e.startUtc, endUtc: e.endUtc }, zone)}.`,
        { updated: true, event: { id: e.id, title: e.title, startIso: e.startIso, endIso: e.endIso } },
      );
    },
  },

  {
    name: "delete_event",
    title: "Remove an event from the shared calendar",
    description:
      "Delete an event from the shared Google Calendar. Use find_event first to resolve the id, and " +
      "confirm with the user which event you are about to remove when more than one could match.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string", description: "Google event id, from find_event or list_events." },
      },
      required: ["eventId"],
    },
    async handler(rawArgs, actor) {
      const args = deleteArgs.parse(rawArgs);
      const result = await deleteEvent(actor, args.eventId, "mcp");
      return textResult(
        `Removed ${result.title ? `"${result.title}"` : "that event"} from the shared calendar.`,
        { deleted: true, eventId: result.deletedId },
      );
    },
  },
];

export const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** The `tools/list` payload. */
export function toolListPayload() {
  return {
    tools: TOOLS.map(({ name, title, description, inputSchema }) => ({
      name,
      title,
      description,
      inputSchema,
    })),
  };
}
