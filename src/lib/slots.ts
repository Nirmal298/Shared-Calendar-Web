/**
 * Smart resolution logic: when a booking conflicts, compute concrete
 * alternative slots instead of just saying "no".
 *
 * Strategy
 *  1. Take the working window for the requested local day (default 09:00–18:00
 *     in the requester's own time zone, configurable).
 *  2. Subtract every busy block on the shared calendar to get free gaps.
 *  3. Slice each gap into candidate slots of the requested duration, aligned to
 *     a tidy granularity so suggestions read as "3:00 PM", not "3:07 PM".
 *  4. Rank by proximity to what the user originally asked for, so the first
 *     suggestion is the smallest possible change to their plan.
 *  5. If the requested day cannot fit the meeting, roll forward over the next
 *     few days rather than returning nothing.
 */
import {
  type Instant,
  formatInZone,
  formatRangeForHumans,
  localDayBounds,
  wallClockOnDay,
} from "./time";
import { type CalendarEvent, mergeBusy } from "./conflict";

export interface WorkingHours {
  /** Local wall-clock start, "HH:mm". */
  start: string;
  /** Local wall-clock end, "HH:mm". */
  end: string;
  /** ISO weekdays that count as working days. 1 = Monday … 7 = Sunday. */
  days?: number[];
}

export const DEFAULT_WORKING_HOURS: WorkingHours = {
  start: "09:00",
  end: "18:00",
  days: [1, 2, 3, 4, 5, 6, 7],
};

export interface SlotSuggestion extends Instant {
  startIso: string;
  endIso: string;
  timeZone: string;
  /** "3:00 PM – 4:00 PM IST on Sat, 14 Mar 2026" */
  label: string;
  /** True when the slot is not on the originally requested local day. */
  onLaterDay: boolean;
}

export interface SuggestOptions {
  /** Desired length in minutes. Defaults to the candidate's own length. */
  durationMinutes?: number;
  /** How many suggestions to return. The spec requires at least 2. */
  limit?: number;
  workingHours?: WorkingHours;
  /** Snap suggestions to this many minutes. */
  granularityMinutes?: number;
  /** How many extra days to search when the requested day is full. */
  lookaheadDays?: number;
  /** Event id to ignore (the event currently being rescheduled). */
  ignoreEventId?: string;
  /** Treat anything before this instant as unbookable. Defaults to now. */
  notBefore?: number;
}

/**
 * Free gaps inside `window` once `busy` is removed.
 * Both inputs and the result are absolute UTC instants.
 */
export function freeGaps(
  window: Instant,
  busy: readonly Instant[],
): Instant[] {
  const clipped = busy
    .map((b) => ({
      startUtc: Math.max(b.startUtc, window.startUtc),
      endUtc: Math.min(b.endUtc, window.endUtc),
    }))
    .filter((b) => b.endUtc > b.startUtc);

  const merged = mergeBusy(clipped);
  const gaps: Instant[] = [];
  let cursor = window.startUtc;

  for (const block of merged) {
    if (block.startUtc > cursor) {
      gaps.push({ startUtc: cursor, endUtc: block.startUtc });
    }
    cursor = Math.max(cursor, block.endUtc);
  }
  if (cursor < window.endUtc) {
    gaps.push({ startUtc: cursor, endUtc: window.endUtc });
  }
  return gaps;
}

/** Round `ms` up to the next `granularity` boundary measured from `origin`. */
function alignUp(ms: number, granularityMs: number, origin: number): number {
  if (ms <= origin) return origin;
  const offset = ms - origin;
  return origin + Math.ceil(offset / granularityMs) * granularityMs;
}

/** The working window for the local day containing `anchorUtc`. */
export function workingWindowForDay(
  anchorUtc: number,
  timeZone: string,
  hours: WorkingHours,
): Instant {
  return {
    startUtc: wallClockOnDay(anchorUtc, timeZone, hours.start),
    endUtc: wallClockOnDay(anchorUtc, timeZone, hours.end),
  };
}

function isWorkingDay(
  anchorUtc: number,
  timeZone: string,
  hours: WorkingHours,
): boolean {
  const allowed = hours.days ?? DEFAULT_WORKING_HOURS.days!;
  // Derive ISO weekday from the local date string to stay zone-correct.
  const iso = formatInZone(anchorUtc, timeZone);
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const weekday = ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;
  return allowed.includes(weekday);
}

/**
 * Suggest alternative slots for `candidate` given everything already booked.
 * Always tries the requested day first and only then rolls forward.
 */
export function suggestAlternativeSlots(
  candidate: Instant & { timeZone: string },
  existing: readonly CalendarEvent[],
  options: SuggestOptions = {},
): SlotSuggestion[] {
  const {
    durationMinutes: wanted,
    limit = 3,
    workingHours = DEFAULT_WORKING_HOURS,
    granularityMinutes = 15,
    lookaheadDays = 7,
    ignoreEventId,
    notBefore = Date.now(),
  } = options;

  const durationMs =
    (wanted ?? Math.round((candidate.endUtc - candidate.startUtc) / 60_000)) *
    60_000;
  if (durationMs <= 0) return [];

  const granularityMs = granularityMinutes * 60_000;
  const zone = candidate.timeZone;

  const busy: Instant[] = existing
    .filter((e) => !ignoreEventId || e.id !== ignoreEventId)
    .map((e) => ({ startUtc: e.startUtc, endUtc: e.endUtc }));

  const requestedDay = localDayBounds(candidate.startUtc, zone);
  const out: SlotSuggestion[] = [];
  const seen = new Set<number>();

  for (let dayOffset = 0; dayOffset <= lookaheadDays; dayOffset++) {
    if (out.length >= limit) break;

    // Step a day at a time using a midday anchor so DST shifts cannot skip
    // or repeat a calendar day.
    const anchor = requestedDay.startUtc + dayOffset * 86_400_000 + 43_200_000;
    if (!isWorkingDay(anchor, zone, workingHours)) continue;

    const window = workingWindowForDay(anchor, zone, workingHours);
    const searchable: Instant = {
      startUtc: Math.max(window.startUtc, notBefore),
      endUtc: window.endUtc,
    };
    if (searchable.endUtc - searchable.startUtc < durationMs) continue;

    for (const gap of freeGaps(searchable, busy)) {
      let start = alignUp(gap.startUtc, granularityMs, window.startUtc);

      while (start + durationMs <= gap.endUtc) {
        if (!seen.has(start)) {
          seen.add(start);
          const slot: Instant = { startUtc: start, endUtc: start + durationMs };
          out.push({
            ...slot,
            startIso: formatInZone(slot.startUtc, zone),
            endIso: formatInZone(slot.endUtc, zone),
            timeZone: zone,
            label: formatRangeForHumans(slot, zone),
            onLaterDay: dayOffset > 0,
          });
        }
        start += granularityMs;
      }
    }

    // Rank what we found on the requested day before rolling forward, so the
    // closest-in-time option is always offered first.
    if (dayOffset === 0 && out.length > 0) {
      rankByProximity(out, candidate.startUtc);
      if (out.length >= limit) break;
    }
  }

  rankByProximity(out, candidate.startUtc);
  return out.slice(0, limit);
}

/** Closest to the originally requested start wins; earlier breaks ties. */
function rankByProximity(slots: SlotSuggestion[], target: number): void {
  slots.sort((a, b) => {
    const da = Math.abs(a.startUtc - target);
    const db = Math.abs(b.startUtc - target);
    return da === db ? a.startUtc - b.startUtc : da - db;
  });
}
