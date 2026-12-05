/**
 * Timezone-aware time primitives.
 *
 * Design rule that the rest of the codebase depends on:
 * every interval is normalised to an absolute instant (epoch milliseconds, UTC)
 * at the system boundary. All comparison, overlap and sorting logic operates on
 * those absolute instants, never on wall-clock strings. Timezone identifiers are
 * re-applied only when rendering a value back to a human or to Google Calendar.
 *
 * This is what makes "2:00 PM IST" and "08:30 UTC" comparable without a class of
 * off-by-one-timezone bugs.
 */
import { DateTime, IANAZone, Interval } from "luxon";

/** An absolute, timezone-independent half-open interval [startUtc, endUtc). */
export interface Instant {
  /** Epoch milliseconds, UTC. */
  startUtc: number;
  /** Epoch milliseconds, UTC. Exclusive. */
  endUtc: number;
}

export class TimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeError";
  }
}

/** Returns true when `tz` is a zone this runtime can actually resolve. */
export function isValidTimeZone(tz: string): boolean {
  return typeof tz === "string" && tz.length > 0 && IANAZone.isValidZone(tz);
}

export function assertValidTimeZone(tz: string): string {
  if (!isValidTimeZone(tz)) {
    throw new TimeError(
      `Unknown IANA time zone: "${tz}". Use a zone id such as "Asia/Kolkata" or "UTC".`,
    );
  }
  return tz;
}

/**
 * Parse an ISO 8601 string into epoch milliseconds.
 *
 * - If the string carries its own offset ("2026-03-14T14:00:00+05:30" or a
 *   trailing "Z"), that offset wins and `fallbackZone` is ignored. This matters:
 *   silently re-interpreting an offset-bearing timestamp in another zone is the
 *   single most common timezone bug in calendar code.
 * - If the string is zone-less ("2026-03-14T14:00:00"), it is read as a wall
 *   clock reading in `fallbackZone`.
 */
export function parseToUtcMillis(iso: string, fallbackZone: string): number {
  if (typeof iso !== "string" || iso.trim() === "") {
    throw new TimeError("Expected a non-empty ISO 8601 date-time string.");
  }
  assertValidTimeZone(fallbackZone);

  const hasExplicitOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso.trim());
  const dt = DateTime.fromISO(iso.trim(), {
    zone: hasExplicitOffset ? undefined : fallbackZone,
    setZone: hasExplicitOffset,
  });

  if (!dt.isValid) {
    throw new TimeError(
      `Could not parse "${iso}" as ISO 8601 (${dt.invalidReason ?? "unknown reason"}).`,
    );
  }
  return dt.toUTC().toMillis();
}

/** Build an {@link Instant} from an ISO range, validating ordering. */
export function toInstant(
  startIso: string,
  endIso: string,
  fallbackZone: string,
): Instant {
  const startUtc = parseToUtcMillis(startIso, fallbackZone);
  const endUtc = parseToUtcMillis(endIso, fallbackZone);

  if (endUtc <= startUtc) {
    throw new TimeError(
      "Event end must be strictly after its start (zero-length and reversed ranges are rejected).",
    );
  }
  return { startUtc, endUtc };
}

/** Render an instant boundary as an ISO string in a specific zone. */
export function formatInZone(utcMillis: number, zone: string): string {
  assertValidTimeZone(zone);
  return DateTime.fromMillis(utcMillis, { zone: "utc" })
    .setZone(zone)
    .toISO({ suppressMilliseconds: true })!;
}

/** Human-facing label, e.g. "2:00 PM – 3:00 PM IST on Sat, 14 Mar". */
export function formatRangeForHumans(
  { startUtc, endUtc }: Instant,
  zone: string,
): string {
  assertValidTimeZone(zone);
  const s = DateTime.fromMillis(startUtc, { zone: "utc" }).setZone(zone);
  const e = DateTime.fromMillis(endUtc, { zone: "utc" }).setZone(zone);
  const sameDay = s.hasSame(e, "day");
  const abbr = s.toFormat("ZZZZ");

  return sameDay
    ? `${s.toFormat("h:mm a")} – ${e.toFormat("h:mm a")} ${abbr} on ${s.toFormat("ccc, d LLL yyyy")}`
    : `${s.toFormat("h:mm a ccc, d LLL")} – ${e.toFormat("h:mm a ccc, d LLL yyyy")} ${abbr}`;
}

export function durationMinutes({ startUtc, endUtc }: Instant): number {
  return Math.round((endUtc - startUtc) / 60_000);
}

/**
 * The calendar day (in `zone`) that an instant starts in, as a half-open
 * instant covering that whole local day. DST-safe: a 23- or 25-hour day is
 * handled correctly because luxon does the arithmetic in the zone.
 */
export function localDayBounds(utcMillis: number, zone: string): Instant {
  assertValidTimeZone(zone);
  const local = DateTime.fromMillis(utcMillis, { zone: "utc" }).setZone(zone);
  return {
    startUtc: local.startOf("day").toUTC().toMillis(),
    endUtc: local.startOf("day").plus({ days: 1 }).toUTC().toMillis(),
  };
}

/**
 * Convert a "HH:mm" wall-clock time on the local day containing `anchorUtc`
 * into an absolute instant. Used to turn working-hours bounds such as "09:00"
 * into real UTC instants for a given day and zone.
 */
export function wallClockOnDay(
  anchorUtc: number,
  zone: string,
  hhmm: string,
): number {
  assertValidTimeZone(zone);
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) throw new TimeError(`Expected a "HH:mm" time, received "${hhmm}".`);

  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 24 || minute > 59 || (hour === 24 && minute !== 0)) {
    throw new TimeError(`"${hhmm}" is not a valid time of day.`);
  }

  const day = DateTime.fromMillis(anchorUtc, { zone: "utc" })
    .setZone(zone)
    .startOf("day");

  // 24:00 means the start of the next calendar day.
  if (hour === 24) return day.plus({ days: 1 }).toUTC().toMillis();

  // set() performs CALENDAR arithmetic, not duration arithmetic. That matters:
  // adding 9 hours to midnight on a spring-forward day lands on 10:00 local,
  // because one of those hours does not exist. set({ hour: 9 }) gives 09:00
  // local on every day of the year, which is what a working-hours bound means.
  return day.set({ hour, minute }).toUTC().toMillis();
}

/** Luxon Interval, handy for callers that want richer date maths. */
export function toLuxonInterval({ startUtc, endUtc }: Instant): Interval {
  return Interval.fromDateTimes(
    DateTime.fromMillis(startUtc, { zone: "utc" }),
    DateTime.fromMillis(endUtc, { zone: "utc" }),
  );
}
