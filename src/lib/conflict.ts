/**
 * Conflict detection engine.
 *
 * Pure, dependency-light and side-effect free so it can be unit tested in
 * isolation from Google Calendar, Mongo and HTTP. Everything here works on
 * absolute UTC instants produced by `src/lib/time.ts`.
 */
import {
  type Instant,
  durationMinutes,
  formatRangeForHumans,
} from "./time";

export interface CalendarEvent extends Instant {
  /** Stable id. For Google-backed events this is the Google event id. */
  id: string;
  title: string;
  /** IANA zone the event was authored in; used for display only. */
  timeZone: string;
  /** Email of the user who owns/created the booking. Drives attribution. */
  ownerEmail: string;
  ownerName?: string;
  description?: string;
}

/** A candidate booking being validated before it is written anywhere. */
export interface CandidateEvent extends Instant {
  /** Present when validating an *edit*; that event is excluded from the scan. */
  id?: string;
  title?: string;
  timeZone: string;
  ownerEmail: string;
}

export interface Conflict {
  /** The already-booked event that the candidate collides with. */
  event: CalendarEvent;
  /** The exact overlapping window, in UTC instants. */
  overlap: Instant;
  overlapMinutes: number;
  /** True when the collision is with a booking owned by a different user. */
  crossUser: boolean;
}

export interface ConflictReport {
  hasConflict: boolean;
  conflicts: Conflict[];
  /** Convenience: distinct owners holding the conflicting slots. */
  blockedBy: { email: string; name?: string }[];
  /** Ready-to-speak sentence for the MCP agent and the UI banner. */
  message: string;
}

/**
 * Strict interval overlap on a half-open range [start, end).
 *
 * Back-to-back bookings do NOT conflict: 14:00–15:00 and 15:00–16:00 share only
 * the boundary instant, and `a.startUtc < b.endUtc && b.startUtc < a.endUtc`
 * is false there. This is the behaviour the specification calls out explicitly.
 */
export function overlaps(a: Instant, b: Instant): boolean {
  return a.startUtc < b.endUtc && b.startUtc < a.endUtc;
}

/** The intersection of two intervals, or null when they do not overlap. */
export function intersection(a: Instant, b: Instant): Instant | null {
  if (!overlaps(a, b)) return null;
  return {
    startUtc: Math.max(a.startUtc, b.startUtc),
    endUtc: Math.min(a.endUtc, b.endUtc),
  };
}

/**
 * Scan `existing` for anything colliding with `candidate`.
 *
 * `candidate.id`, when set, is excluded so that editing an event does not make
 * it conflict with its own previous version.
 */
export function detectConflicts(
  candidate: CandidateEvent,
  existing: readonly CalendarEvent[],
): ConflictReport {
  const conflicts: Conflict[] = [];

  for (const event of existing) {
    if (candidate.id && event.id === candidate.id) continue;

    const overlap = intersection(candidate, event);
    if (!overlap) continue;

    conflicts.push({
      event,
      overlap,
      overlapMinutes: durationMinutes(overlap),
      crossUser:
        event.ownerEmail.toLowerCase() !== candidate.ownerEmail.toLowerCase(),
    });
  }

  // Earliest collision first — that is the one a human cares about most.
  conflicts.sort((x, y) => x.event.startUtc - y.event.startUtc);

  const blockedBy = dedupeOwners(conflicts);

  return {
    hasConflict: conflicts.length > 0,
    conflicts,
    blockedBy,
    message: describeConflicts(conflicts, candidate.timeZone),
  };
}

function dedupeOwners(conflicts: readonly Conflict[]) {
  const seen = new Map<string, { email: string; name?: string }>();
  for (const c of conflicts) {
    const key = c.event.ownerEmail.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, { email: c.event.ownerEmail, name: c.event.ownerName });
    }
  }
  return [...seen.values()];
}

/**
 * Build the human sentence used verbatim by the UI banner and spoken back by
 * the AI agent, e.g.
 * "That time overlaps with Asha's booking \"Design sync\" (2:30 PM – 3:30 PM IST on Sat, 14 Mar 2026)."
 */
export function describeConflicts(
  conflicts: readonly Conflict[],
  displayZone: string,
): string {
  if (conflicts.length === 0) return "No conflicts — the slot is free.";

  const render = (c: Conflict) => {
    const who = c.event.ownerName?.trim() || c.event.ownerEmail;
    const when = formatRangeForHumans(
      { startUtc: c.event.startUtc, endUtc: c.event.endUtc },
      displayZone,
    );
    return `${who}'s booking "${c.event.title}" (${when})`;
  };

  if (conflicts.length === 1) {
    return `That time overlaps with ${render(conflicts[0])}.`;
  }
  const head = conflicts.slice(0, -1).map(render).join(", ");
  const tail = render(conflicts[conflicts.length - 1]);
  return `That time overlaps with ${head} and ${tail}.`;
}

/**
 * Merge a set of intervals into the minimal set of disjoint busy blocks.
 * Adjacent blocks that merely touch (15:00 end, 15:00 start) are fused, because
 * for *availability* purposes there is no free gap between them.
 */
export function mergeBusy(intervals: readonly Instant[]): Instant[] {
  if (intervals.length === 0) return [];

  const sorted = [...intervals].sort((a, b) => a.startUtc - b.startUtc);
  const merged: Instant[] = [{ ...sorted[0] }];

  for (const current of sorted.slice(1)) {
    const last = merged[merged.length - 1];
    if (current.startUtc <= last.endUtc) {
      last.endUtc = Math.max(last.endUtc, current.endUtc);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}
