import { describe, it, expect } from "vitest";
import {
  type CalendarEvent,
  detectConflicts,
  intersection,
  mergeBusy,
  overlaps,
} from "@/lib/conflict";
import { toInstant } from "@/lib/time";

const IST = "Asia/Kolkata";
const UTC = "UTC";

/** Helper: build a stored event from wall-clock ISO + zone. */
function ev(
  id: string,
  title: string,
  startIso: string,
  endIso: string,
  ownerEmail: string,
  zone = IST,
  ownerName?: string,
): CalendarEvent {
  return {
    id,
    title,
    ...toInstant(startIso, endIso, zone),
    timeZone: zone,
    ownerEmail,
    ownerName,
  };
}

const USER_A = "asha@example.com";
const USER_B = "bharat@example.com";

describe("overlaps() — half-open interval semantics", () => {
  it("treats exact back-to-back bookings as NON-conflicting", () => {
    // The specification calls this out explicitly:
    // 14:00-15:00 and 15:00-16:00 must not collide.
    const first = toInstant("2026-06-10T14:00:00", "2026-06-10T15:00:00", IST);
    const second = toInstant("2026-06-10T15:00:00", "2026-06-10T16:00:00", IST);

    expect(overlaps(first, second)).toBe(false);
    expect(overlaps(second, first)).toBe(false);
    expect(intersection(first, second)).toBeNull();
  });

  it("detects a partial overlap in both directions", () => {
    const a = toInstant("2026-06-10T14:00:00", "2026-06-10T15:00:00", IST);
    const b = toInstant("2026-06-10T14:30:00", "2026-06-10T15:30:00", IST);

    expect(overlaps(a, b)).toBe(true);
    expect(overlaps(b, a)).toBe(true);
    expect(intersection(a, b)).toEqual({
      startUtc: b.startUtc,
      endUtc: a.endUtc,
    });
  });

  it("detects full containment", () => {
    const outer = toInstant("2026-06-10T09:00:00", "2026-06-10T18:00:00", IST);
    const inner = toInstant("2026-06-10T13:00:00", "2026-06-10T13:30:00", IST);
    expect(overlaps(outer, inner)).toBe(true);
    expect(intersection(outer, inner)).toEqual(inner);
  });

  it("detects identical ranges", () => {
    const a = toInstant("2026-06-10T11:00:00", "2026-06-10T12:00:00", IST);
    expect(overlaps(a, { ...a })).toBe(true);
  });

  it("does not collide on disjoint ranges", () => {
    const morning = toInstant("2026-06-10T09:00:00", "2026-06-10T10:00:00", IST);
    const evening = toInstant("2026-06-10T17:00:00", "2026-06-10T18:00:00", IST);
    expect(overlaps(morning, evening)).toBe(false);
  });
});

describe("detectConflicts() — cross-user attribution", () => {
  it("flags the spec's worked example and names the holder", () => {
    // User A already holds 2:30 PM - 3:30 PM IST.
    const existing = [
      ev("a1", "Design sync", "2026-06-10T14:30:00", "2026-06-10T15:30:00",
         USER_A, IST, "Asha"),
    ];
    // User B attempts 2:00 PM - 3:00 PM IST.
    const candidate = {
      ...toInstant("2026-06-10T14:00:00", "2026-06-10T15:00:00", IST),
      timeZone: IST,
      ownerEmail: USER_B,
    };

    const report = detectConflicts(candidate, existing);

    expect(report.hasConflict).toBe(true);
    expect(report.conflicts).toHaveLength(1);
    expect(report.conflicts[0].crossUser).toBe(true);
    expect(report.conflicts[0].overlapMinutes).toBe(30);
    expect(report.blockedBy).toEqual([{ email: USER_A, name: "Asha" }]);
    expect(report.message).toContain("Asha");
    expect(report.message).toContain("Design sync");
  });

  it("returns a clean report when nothing overlaps", () => {
    const existing = [
      ev("a1", "Standup", "2026-06-10T09:00:00", "2026-06-10T09:15:00", USER_A),
    ];
    const candidate = {
      ...toInstant("2026-06-10T11:00:00", "2026-06-10T12:00:00", IST),
      timeZone: IST,
      ownerEmail: USER_B,
    };

    const report = detectConflicts(candidate, existing);
    expect(report.hasConflict).toBe(false);
    expect(report.blockedBy).toEqual([]);
    expect(report.message).toMatch(/no conflicts/i);
  });

  it("marks same-user collisions as not cross-user", () => {
    const existing = [
      ev("a1", "Focus block", "2026-06-10T14:00:00", "2026-06-10T16:00:00", USER_A),
    ];
    const candidate = {
      ...toInstant("2026-06-10T15:00:00", "2026-06-10T15:30:00", IST),
      timeZone: IST,
      ownerEmail: USER_A,
    };

    const report = detectConflicts(candidate, existing);
    expect(report.hasConflict).toBe(true);
    expect(report.conflicts[0].crossUser).toBe(false);
  });

  it("excludes the event being edited from its own conflict scan", () => {
    // Regression guard: an edit that keeps the same time must not report that
    // the event conflicts with its own stored copy.
    const existing = [
      ev("e1", "Architecture review", "2026-06-10T14:00:00",
         "2026-06-10T15:00:00", USER_A),
    ];
    const candidate = {
      id: "e1",
      ...toInstant("2026-06-10T14:00:00", "2026-06-10T15:15:00", IST),
      timeZone: IST,
      ownerEmail: USER_A,
    };

    expect(detectConflicts(candidate, existing).hasConflict).toBe(false);
  });

  it("reports multiple collisions ordered by start time", () => {
    const existing = [
      ev("late", "Later", "2026-06-10T15:00:00", "2026-06-10T16:00:00",
         USER_A, IST, "Asha"),
      ev("early", "Earlier", "2026-06-10T13:00:00", "2026-06-10T14:30:00",
         USER_B, IST, "Bharat"),
    ];
    const candidate = {
      ...toInstant("2026-06-10T13:30:00", "2026-06-10T15:30:00", IST),
      timeZone: IST,
      ownerEmail: "carol@example.com",
    };

    const report = detectConflicts(candidate, existing);
    expect(report.conflicts.map((c) => c.event.id)).toEqual(["early", "late"]);
    expect(report.blockedBy).toHaveLength(2);
    expect(report.message).toContain(" and ");
  });

  it("deduplicates a single owner holding several conflicting slots", () => {
    const existing = [
      ev("x", "One", "2026-06-10T13:00:00", "2026-06-10T14:00:00", USER_A, IST, "Asha"),
      ev("y", "Two", "2026-06-10T14:30:00", "2026-06-10T15:00:00", USER_A, IST, "Asha"),
    ];
    const candidate = {
      ...toInstant("2026-06-10T13:30:00", "2026-06-10T15:00:00", IST),
      timeZone: IST,
      ownerEmail: USER_B,
    };

    const report = detectConflicts(candidate, existing);
    expect(report.conflicts).toHaveLength(2);
    expect(report.blockedBy).toHaveLength(1);
  });
});

describe("detectConflicts() — timezone correctness", () => {
  it("collides an IST booking with the same absolute time expressed in UTC", () => {
    // 14:00 IST == 08:30 UTC. Naive string comparison would miss this entirely.
    const existing = [
      ev("utc1", "Global sync", "2026-06-10T08:30:00", "2026-06-10T09:30:00",
         USER_A, UTC, "Asha"),
    ];
    const candidate = {
      ...toInstant("2026-06-10T14:00:00", "2026-06-10T15:00:00", IST),
      timeZone: IST,
      ownerEmail: USER_B,
    };

    const report = detectConflicts(candidate, existing);
    expect(report.hasConflict).toBe(true);
    expect(report.conflicts[0].overlapMinutes).toBe(60);
  });

  it("does NOT collide events that only look identical as wall-clock strings", () => {
    // 14:00 UTC is 19:30 IST — a different instant entirely.
    const existing = [
      ev("utc1", "UTC meeting", "2026-06-10T14:00:00", "2026-06-10T15:00:00",
         USER_A, UTC),
    ];
    const candidate = {
      ...toInstant("2026-06-10T14:00:00", "2026-06-10T15:00:00", IST),
      timeZone: IST,
      ownerEmail: USER_B,
    };

    expect(detectConflicts(candidate, existing).hasConflict).toBe(false);
  });

  it("honours an explicit offset embedded in the ISO string over the fallback zone", () => {
    // Passing a +05:30 string with a UTC fallback must keep the +05:30 meaning.
    const withOffset = toInstant(
      "2026-06-10T14:00:00+05:30",
      "2026-06-10T15:00:00+05:30",
      UTC,
    );
    const asIst = toInstant("2026-06-10T14:00:00", "2026-06-10T15:00:00", IST);
    expect(withOffset).toEqual(asIst);
  });

  it("treats back-to-back across zones as non-conflicting", () => {
    // 15:00 IST ends exactly when 09:30 UTC begins.
    const existing = [
      ev("u", "UTC block", "2026-06-10T09:30:00", "2026-06-10T10:30:00", USER_A, UTC),
    ];
    const candidate = {
      ...toInstant("2026-06-10T14:00:00", "2026-06-10T15:00:00", IST),
      timeZone: IST,
      ownerEmail: USER_B,
    };

    expect(detectConflicts(candidate, existing).hasConflict).toBe(false);
  });
});

describe("mergeBusy()", () => {
  it("fuses overlapping and touching blocks, leaves real gaps alone", () => {
    const merged = mergeBusy([
      toInstant("2026-06-10T10:00:00", "2026-06-10T11:00:00", UTC),
      toInstant("2026-06-10T10:30:00", "2026-06-10T12:00:00", UTC), // overlaps
      toInstant("2026-06-10T12:00:00", "2026-06-10T13:00:00", UTC), // touches
      toInstant("2026-06-10T15:00:00", "2026-06-10T16:00:00", UTC), // separate
    ]);

    expect(merged).toHaveLength(2);
    expect(merged[0]).toEqual(
      toInstant("2026-06-10T10:00:00", "2026-06-10T13:00:00", UTC),
    );
    expect(merged[1]).toEqual(
      toInstant("2026-06-10T15:00:00", "2026-06-10T16:00:00", UTC),
    );
  });

  it("returns an empty list for no input and does not mutate its argument", () => {
    const input = [toInstant("2026-06-10T10:00:00", "2026-06-10T11:00:00", UTC)];
    const snapshot = structuredClone(input);
    mergeBusy(input);
    expect(mergeBusy([])).toEqual([]);
    expect(input).toEqual(snapshot);
  });
});
