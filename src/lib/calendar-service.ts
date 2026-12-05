/**
 * Calendar orchestration — the single place where Google Calendar, MongoDB and
 * the conflict engine meet.
 *
 * Both surfaces (the REST API used by the Vercel frontend and the MCP server
 * used by Claude) call straight into this module, so the conflict rules cannot
 * drift between "what the website does" and "what the AI agent does".
 *
 * Google Calendar is the source of truth for event times. Mongo stores the
 * ownership metadata and the conflict audit trail that Google cannot hold.
 */
import type { calendar_v3 } from "googleapis";
import { env, workingHoursFromEnv } from "./env";
import { calendarForUser } from "./google";
import { conflictLogs, ensureIndexes, eventMeta, users } from "./db";
import { colorForEmail } from "./models";
import {
  type CalendarEvent,
  type ConflictReport,
  detectConflicts,
} from "./conflict";
import { type SlotSuggestion, suggestAlternativeSlots } from "./slots";
import {
  type Instant,
  assertValidTimeZone,
  formatInZone,
  formatRangeForHumans,
  localDayBounds,
  parseToUtcMillis,
  toInstant,
} from "./time";

/** Private extended property Google stores for us, surviving edits in any client. */
const OWNER_PROP = "sharedCalendarOwnerEmail";
const OWNER_NAME_PROP = "sharedCalendarOwnerName";

export interface Actor {
  email: string;
  name?: string;
  timeZone?: string;
}

export interface PublicEvent {
  id: string;
  title: string;
  description?: string;
  startIso: string;
  endIso: string;
  startUtc: number;
  endUtc: number;
  timeZone: string;
  allDay: boolean;
  ownerEmail: string;
  ownerName?: string;
  ownerColor: string;
  isMine: boolean;
  htmlLink?: string;
  updatedAt?: string;
}

export interface ConflictResult {
  ok: false;
  reason: "conflict";
  report: ConflictReport;
  suggestions: SlotSuggestion[];
  /** One ready-to-speak paragraph for the AI agent and the UI banner. */
  message: string;
}

export interface SuccessResult<T> {
  ok: true;
  data: T;
}

export type MutationResult<T> = SuccessResult<T> | ConflictResult;

export class CalendarServiceError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "CalendarServiceError";
  }
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Fetch events from the shared calendar within a window.
 *
 * `singleEvents: true` expands recurring events into concrete instances — with
 * it off, a weekly standup appears once and conflict detection misses every
 * occurrence but the first.
 */
export async function listRawEvents(
  actorEmail: string,
  timeMinUtc: number,
  timeMaxUtc: number,
): Promise<calendar_v3.Schema$Event[]> {
  const calendar = await calendarForUser(actorEmail);
  const collected: calendar_v3.Schema$Event[] = [];
  let pageToken: string | undefined;

  do {
    const { data } = await calendar.events.list({
      calendarId: env().SHARED_CALENDAR_ID,
      timeMin: new Date(timeMinUtc).toISOString(),
      timeMax: new Date(timeMaxUtc).toISOString(),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 2500,
      showDeleted: false,
      pageToken,
    });
    collected.push(...(data.items ?? []));
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken);

  return collected.filter((e) => e.status !== "cancelled");
}

/** Convert a Google event into our internal shape. Returns null if unusable. */
export function toCalendarEvent(
  raw: calendar_v3.Schema$Event,
  fallbackZone: string,
): (CalendarEvent & { allDay: boolean; htmlLink?: string; updatedAt?: string }) | null {
  if (!raw.id) return null;

  const allDay = Boolean(raw.start?.date && !raw.start?.dateTime);
  const zone = raw.start?.timeZone ?? fallbackZone;

  let startUtc: number;
  let endUtc: number;

  try {
    if (allDay) {
      // Google encodes all-day events as exclusive date ranges.
      startUtc = parseToUtcMillis(`${raw.start!.date}T00:00:00`, zone);
      endUtc = parseToUtcMillis(`${raw.end!.date}T00:00:00`, zone);
    } else {
      if (!raw.start?.dateTime || !raw.end?.dateTime) return null;
      startUtc = parseToUtcMillis(raw.start.dateTime, zone);
      endUtc = parseToUtcMillis(raw.end.dateTime, zone);
    }
  } catch {
    return null;
  }

  if (!(endUtc > startUtc)) return null;

  const priv = raw.extendedProperties?.private ?? {};
  const ownerEmail =
    priv[OWNER_PROP] ||
    raw.creator?.email ||
    raw.organizer?.email ||
    "unknown@unknown";
  const ownerName =
    priv[OWNER_NAME_PROP] ||
    raw.creator?.displayName ||
    raw.organizer?.displayName ||
    undefined;

  return {
    id: raw.id,
    title: raw.summary?.trim() || "(no title)",
    description: raw.description ?? undefined,
    startUtc,
    endUtc,
    timeZone: zone,
    ownerEmail,
    ownerName,
    allDay,
    htmlLink: raw.htmlLink ?? undefined,
    updatedAt: raw.updated ?? undefined,
  };
}

/**
 * Events that actually occupy time.
 *
 * All-day entries and anything explicitly marked "Free" in Google are shown in
 * the UI but never block a booking — matching how Google itself treats
 * transparency. This is documented behaviour, not an oversight.
 */
export function blockingEvents(
  events: readonly (CalendarEvent & { allDay: boolean })[],
  rawById: Map<string, calendar_v3.Schema$Event>,
): CalendarEvent[] {
  return events.filter((e) => {
    if (e.allDay) return false;
    return rawById.get(e.id)?.transparency !== "transparent";
  });
}

export interface LoadedWindow {
  all: (CalendarEvent & { allDay: boolean; htmlLink?: string; updatedAt?: string })[];
  blocking: CalendarEvent[];
}

export async function loadWindow(
  actorEmail: string,
  timeMinUtc: number,
  timeMaxUtc: number,
): Promise<LoadedWindow> {
  const fallbackZone = env().DEFAULT_TIMEZONE;
  const raw = await listRawEvents(actorEmail, timeMinUtc, timeMaxUtc);
  const rawById = new Map(raw.filter((r) => r.id).map((r) => [r.id!, r]));

  const all = raw
    .map((r) => toCalendarEvent(r, fallbackZone))
    .filter((e): e is NonNullable<typeof e> => e !== null);

  return { all, blocking: blockingEvents(all, rawById) };
}

export function toPublicEvent(
  e: CalendarEvent & { allDay: boolean; htmlLink?: string; updatedAt?: string },
  viewerEmail: string,
  displayZone: string,
): PublicEvent {
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    startIso: formatInZone(e.startUtc, displayZone),
    endIso: formatInZone(e.endUtc, displayZone),
    startUtc: e.startUtc,
    endUtc: e.endUtc,
    timeZone: e.timeZone,
    allDay: e.allDay,
    ownerEmail: e.ownerEmail,
    ownerName: e.ownerName,
    ownerColor: colorForEmail(e.ownerEmail),
    isMine: e.ownerEmail.toLowerCase() === viewerEmail.toLowerCase(),
    htmlLink: e.htmlLink,
    updatedAt: e.updatedAt,
  };
}

/* -------------------------------------------------------------------------- */
/* Conflict checking                                                           */
/* -------------------------------------------------------------------------- */

export interface CheckInput {
  actor: Actor;
  startIso: string;
  endIso: string;
  timeZone: string;
  ignoreEventId?: string;
  suggestionLimit?: number;
}

export interface CheckOutcome {
  report: ConflictReport;
  suggestions: SlotSuggestion[];
  instant: Instant;
  blocking: CalendarEvent[];
}

/**
 * Core pre-flight check. Loads a generous window around the requested time so
 * that same-day suggestions and look-ahead days are both covered by one fetch.
 */
export async function checkSlot({
  actor,
  startIso,
  endIso,
  timeZone,
  ignoreEventId,
  suggestionLimit = 3,
}: CheckInput): Promise<CheckOutcome> {
  assertValidTimeZone(timeZone);
  const instant = toInstant(startIso, endIso, timeZone);

  const day = localDayBounds(instant.startUtc, timeZone);
  const windowStart = Math.min(day.startUtc, instant.startUtc) - 86_400_000;
  const windowEnd = Math.max(day.endUtc, instant.endUtc) + 9 * 86_400_000;

  const { blocking } = await loadWindow(actor.email, windowStart, windowEnd);

  const report = detectConflicts(
    { ...instant, id: ignoreEventId, timeZone, ownerEmail: actor.email },
    blocking,
  );

  const suggestions = report.hasConflict
    ? suggestAlternativeSlots({ ...instant, timeZone }, blocking, {
        limit: suggestionLimit,
        workingHours: workingHoursFromEnv(),
        ignoreEventId,
        notBefore: Date.now(),
      })
    : [];

  return { report, suggestions, instant, blocking };
}

/** Assemble the sentence the agent speaks and the UI banner shows. */
export function conflictMessage(
  report: ConflictReport,
  suggestions: SlotSuggestion[],
  displayZone: string,
): string {
  if (!report.hasConflict) return "The slot is free.";

  const lines = [report.message];
  if (suggestions.length > 0) {
    lines.push(
      `The nearest free ${suggestions.length === 1 ? "slot is" : "slots are"}: ` +
        suggestions.map((s, i) => `(${i + 1}) ${s.label}`).join(", ") +
        ".",
    );
  } else {
    lines.push(
      `No alternative slot is free within working hours over the next week in ${displayZone}.`,
    );
  }
  return lines.join(" ");
}

/* -------------------------------------------------------------------------- */
/* Writing                                                                     */
/* -------------------------------------------------------------------------- */

export interface CreateInput {
  actor: Actor;
  title: string;
  startIso: string;
  endIso: string;
  timeZone: string;
  description?: string;
  /** Book anyway despite a conflict. The override is always audited. */
  force?: boolean;
  source: "web" | "mcp";
}

export async function createEvent(
  input: CreateInput,
): Promise<MutationResult<PublicEvent>> {
  const { actor, title, timeZone, source } = input;
  if (!title?.trim()) {
    throw new CalendarServiceError("An event title is required.", 400);
  }

  const { report, suggestions, instant } = await checkSlot({
    actor,
    startIso: input.startIso,
    endIso: input.endIso,
    timeZone,
  });

  if (report.hasConflict) {
    await logConflict({
      actor, title, instant, timeZone, report, suggestions, source,
      outcome: input.force ? "forced" : "rejected",
    });

    if (!input.force) {
      return {
        ok: false,
        reason: "conflict",
        report,
        suggestions,
        message: conflictMessage(report, suggestions, timeZone),
      };
    }
  }

  const calendar = await calendarForUser(actor.email);
  const { data } = await calendar.events.insert({
    calendarId: env().SHARED_CALENDAR_ID,
    requestBody: {
      summary: title.trim(),
      description: input.description?.trim() || undefined,
      start: { dateTime: formatInZone(instant.startUtc, timeZone), timeZone },
      end: { dateTime: formatInZone(instant.endUtc, timeZone), timeZone },
      extendedProperties: {
        private: {
          [OWNER_PROP]: actor.email,
          ...(actor.name ? { [OWNER_NAME_PROP]: actor.name } : {}),
        },
      },
    },
  });

  const created = toCalendarEvent(data, timeZone);
  if (!created) {
    throw new CalendarServiceError("Google accepted the event but returned an unreadable payload.", 502);
  }

  await upsertEventMeta(created, actor, source);
  return { ok: true, data: toPublicEvent(created, actor.email, timeZone) };
}

export interface UpdateInput {
  actor: Actor;
  eventId: string;
  title?: string;
  startIso?: string;
  endIso?: string;
  timeZone?: string;
  description?: string;
  force?: boolean;
  source: "web" | "mcp";
}

export async function updateEvent(
  input: UpdateInput,
): Promise<MutationResult<PublicEvent>> {
  const { actor, eventId, source } = input;
  const calendar = await calendarForUser(actor.email);

  const { data: existing } = await calendar.events.get({
    calendarId: env().SHARED_CALENDAR_ID,
    eventId,
  });

  const current = toCalendarEvent(existing, env().DEFAULT_TIMEZONE);
  if (!current) {
    throw new CalendarServiceError("That event could not be read from the shared calendar.", 404);
  }

  const timeZone = input.timeZone ?? current.timeZone;
  assertValidTimeZone(timeZone);

  // A time change only needs re-validation when the times actually move.
  const nextStartIso = input.startIso ?? formatInZone(current.startUtc, timeZone);
  const nextEndIso = input.endIso ?? formatInZone(current.endUtc, timeZone);
  const next = toInstant(nextStartIso, nextEndIso, timeZone);
  const timesChanged =
    next.startUtc !== current.startUtc || next.endUtc !== current.endUtc;

  if (timesChanged) {
    const { report, suggestions } = await checkSlot({
      actor,
      startIso: nextStartIso,
      endIso: nextEndIso,
      timeZone,
      ignoreEventId: eventId,
    });

    if (report.hasConflict) {
      await logConflict({
        actor,
        title: input.title ?? current.title,
        instant: next, timeZone, report, suggestions, source,
        outcome: input.force ? "forced" : "rejected",
      });

      if (!input.force) {
        return {
          ok: false,
          reason: "conflict",
          report,
          suggestions,
          message: conflictMessage(report, suggestions, timeZone),
        };
      }
    }
  }

  const requestBody: calendar_v3.Schema$Event = {};
  if (input.title !== undefined) requestBody.summary = input.title.trim();
  if (input.description !== undefined) requestBody.description = input.description.trim();
  if (timesChanged || input.timeZone) {
    requestBody.start = { dateTime: formatInZone(next.startUtc, timeZone), timeZone };
    requestBody.end = { dateTime: formatInZone(next.endUtc, timeZone), timeZone };
  }

  const { data: updated } = await calendar.events.patch({
    calendarId: env().SHARED_CALENDAR_ID,
    eventId,
    requestBody,
  });

  const result = toCalendarEvent(updated, timeZone);
  if (!result) {
    throw new CalendarServiceError("Google accepted the update but returned an unreadable payload.", 502);
  }

  await upsertEventMeta(result, { email: result.ownerEmail, name: result.ownerName }, source);
  return { ok: true, data: toPublicEvent(result, actor.email, timeZone) };
}

export async function deleteEvent(
  actor: Actor,
  eventId: string,
  source: "web" | "mcp",
): Promise<{ deletedId: string; title?: string }> {
  const calendar = await calendarForUser(actor.email);

  let title: string | undefined;
  try {
    const { data } = await calendar.events.get({
      calendarId: env().SHARED_CALENDAR_ID,
      eventId,
    });
    title = data.summary ?? undefined;
  } catch {
    // Reading the title is best-effort; the delete itself is what matters.
  }

  await calendar.events.delete({ calendarId: env().SHARED_CALENDAR_ID, eventId });

  await ensureIndexes();
  const meta = await eventMeta();
  await meta.updateOne(
    { googleEventId: eventId },
    { $set: { deletedAt: new Date(), updatedAt: new Date(), source } },
  );

  return { deletedId: eventId, title };
}

/* -------------------------------------------------------------------------- */
/* Persistence helpers                                                         */
/* -------------------------------------------------------------------------- */

async function upsertEventMeta(
  event: CalendarEvent,
  actor: Actor,
  source: "web" | "mcp" | "sync",
): Promise<void> {
  await ensureIndexes();
  const meta = await eventMeta();
  const now = new Date();

  await meta.updateOne(
    { googleEventId: event.id },
    {
      $set: {
        calendarId: env().SHARED_CALENDAR_ID,
        startUtc: event.startUtc,
        endUtc: event.endUtc,
        timeZone: event.timeZone,
        title: event.title,
        ownerEmail: event.ownerEmail || actor.email,
        ownerName: event.ownerName ?? actor.name,
        source,
        updatedAt: now,
        deletedAt: undefined,
      },
      $setOnInsert: { googleEventId: event.id, createdAt: now },
    },
    { upsert: true },
  );
}

async function logConflict(args: {
  actor: Actor;
  title: string;
  instant: Instant;
  timeZone: string;
  report: ConflictReport;
  suggestions: SlotSuggestion[];
  source: "web" | "mcp";
  outcome: "rejected" | "forced";
}): Promise<void> {
  try {
    await ensureIndexes();
    const logs = await conflictLogs();
    await logs.insertOne({
      attemptedByEmail: args.actor.email,
      attemptedTitle: args.title,
      attemptedStartUtc: args.instant.startUtc,
      attemptedEndUtc: args.instant.endUtc,
      attemptedTimeZone: args.timeZone,
      conflictsWith: args.report.conflicts.map((c) => ({
        googleEventId: c.event.id,
        title: c.event.title,
        ownerEmail: c.event.ownerEmail,
        startUtc: c.event.startUtc,
        endUtc: c.event.endUtc,
        overlapMinutes: c.overlapMinutes,
        crossUser: c.crossUser,
      })),
      suggestedSlots: args.suggestions.map((s) => ({
        startUtc: s.startUtc,
        endUtc: s.endUtc,
        label: s.label,
      })),
      source: args.source,
      outcome: args.outcome,
      createdAt: new Date(),
    });
  } catch (err) {
    // The audit log must never block a booking decision.
    console.error("[conflict-log] failed to persist", err);
  }
}

/** Record or refresh a user, assigning a stable display colour. */
export async function upsertUser(profile: {
  email: string;
  name?: string;
  picture?: string;
  timeZone?: string;
}): Promise<void> {
  await ensureIndexes();
  const col = await users();
  const now = new Date();

  await col.updateOne(
    { email: profile.email },
    {
      $set: {
        name: profile.name,
        picture: profile.picture,
        ...(profile.timeZone ? { timeZone: profile.timeZone } : {}),
        updatedAt: now,
        lastLoginAt: now,
      },
      $setOnInsert: { email: profile.email, createdAt: now },
    },
    { upsert: true },
  );
}

export { formatRangeForHumans };
