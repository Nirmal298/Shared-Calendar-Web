import { describe, it, expect } from "vitest";
import { type CalendarEvent, overlaps } from "@/lib/conflict";
import {
  DEFAULT_WORKING_HOURS,
  freeGaps,
  suggestAlternativeSlots,
  workingWindowForDay,
} from "@/lib/slots";
import { formatInZone, toInstant } from "@/lib/time";

const IST = "Asia/Kolkata";
const UTC = "UTC";
const USER_A = "asha@example.com";
const USER_B = "bharat@example.com";

/** Every test pins `notBefore` so results never depend on the real clock. */
const DAY = "2026-06-10";
const NOT_BEFORE = toInstant(`${DAY}T00:00:00`, `${DAY}T00:00:01`, IST).startUtc;

function ev(
  id: string,
  startIso: string,
  endIso: string,
  ownerEmail = USER_A,
  zone = IST,
): CalendarEvent {
  return {
    id,
    title: `Event ${id}`,
    ...toInstant(startIso, endIso, zone),
    timeZone: zone,
    ownerEmail,
  };
}

/** Local "HH:mm" of a slot, for readable assertions. */
const hhmm = (utc: number, zone = IST) => formatInZone(utc, zone).slice(11, 16);

describe("freeGaps()", () => {
  it("returns the whole window when nothing is busy", () => {
    const window = toInstant(`${DAY}T09:00:00`, `${DAY}T18:00:00`, IST);
    expect(freeGaps(window, [])).toEqual([window]);
  });

  it("splits the window around a busy block", () => {
    const window = toInstant(`${DAY}T09:00:00`, `${DAY}T18:00:00`, IST);
    const busy = [toInstant(`${DAY}T12:00:00`, `${DAY}T13:00:00`, IST)];

    const gaps = freeGaps(window, busy);
    expect(gaps).toHaveLength(2);
    expect(hhmm(gaps[0].endUtc)).toBe("12:00");
    expect(hhmm(gaps[1].startUtc)).toBe("13:00");
  });

  it("clips busy blocks that spill outside the window", () => {
    const window = toInstant(`${DAY}T09:00:00`, `${DAY}T18:00:00`, IST);
    const busy = [toInstant(`${DAY}T07:00:00`, `${DAY}T10:00:00`, IST)];

    const gaps = freeGaps(window, busy);
    expect(gaps).toHaveLength(1);
    expect(hhmm(gaps[0].startUtc)).toBe("10:00");
    expect(hhmm(gaps[0].endUtc)).toBe("18:00");
  });

  it("returns nothing when the window is fully booked", () => {
    const window = toInstant(`${DAY}T09:00:00`, `${DAY}T18:00:00`, IST);
    const busy = [toInstant(`${DAY}T08:00:00`, `${DAY}T19:00:00`, IST)];
    expect(freeGaps(window, busy)).toEqual([]);
  });
});

describe("workingWindowForDay()", () => {
  it("resolves 09:00-18:00 local for the requested day", () => {
    const anchor = toInstant(`${DAY}T14:00:00`, `${DAY}T15:00:00`, IST).startUtc;
    const w = workingWindowForDay(anchor, IST, DEFAULT_WORKING_HOURS);
    expect(hhmm(w.startUtc)).toBe("09:00");
    expect(hhmm(w.endUtc)).toBe("18:00");
  });
});

describe("suggestAlternativeSlots() — the spec's worked example", () => {
  // User A holds 2:30 PM - 3:30 PM IST; User B wanted 2:00 PM - 3:00 PM.
  const existing = [ev("a1", `${DAY}T14:30:00`, `${DAY}T15:30:00`, USER_A)];
  const candidate = {
    ...toInstant(`${DAY}T14:00:00`, `${DAY}T15:00:00`, IST),
    timeZone: IST,
  };

  it("returns at least 2 alternatives as the spec requires", () => {
    const slots = suggestAlternativeSlots(candidate, existing, {
      notBefore: NOT_BEFORE,
    });
    expect(slots.length).toBeGreaterThanOrEqual(2);
  });

  it("preserves the requested duration on every suggestion", () => {
    const slots = suggestAlternativeSlots(candidate, existing, {
      notBefore: NOT_BEFORE,
    });
    for (const s of slots) {
      expect(s.endUtc - s.startUtc).toBe(60 * 60_000);
    }
  });

  it("never suggests a slot that collides with an existing booking", () => {
    const slots = suggestAlternativeSlots(candidate, existing, {
      limit: 10,
      notBefore: NOT_BEFORE,
    });
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) {
      for (const e of existing) {
        expect(overlaps(s, e)).toBe(false);
      }
    }
  });

  it("keeps every suggestion inside 09:00-18:00 local working hours", () => {
    const slots = suggestAlternativeSlots(candidate, existing, {
      limit: 10,
      notBefore: NOT_BEFORE,
    });
    for (const s of slots) {
      expect(hhmm(s.startUtc) >= "09:00").toBe(true);
      expect(hhmm(s.endUtc) <= "18:00").toBe(true);
    }
  });

  it("ranks the closest option to the original request first", () => {
    const slots = suggestAlternativeSlots(candidate, existing, {
      notBefore: NOT_BEFORE,
    });
    // 13:30-14:30 ends exactly as A's 14:30 booking starts (back-to-back, legal)
    // and is only 30 minutes from the requested 14:00 start.
    expect(hhmm(slots[0].startUtc)).toBe("13:30");
    expect(slots[0].onLaterDay).toBe(false);
  });

  it("produces human-readable labels and ISO strings in the requested zone", () => {
    const [first] = suggestAlternativeSlots(candidate, existing, {
      notBefore: NOT_BEFORE,
    });
    expect(first.timeZone).toBe(IST);
    expect(first.startIso).toContain("+05:30");
    expect(first.label).toMatch(/\d{1,2}:\d{2} (AM|PM)/);
  });

  it("snaps suggestions to the configured granularity", () => {
    const slots = suggestAlternativeSlots(
      { ...toInstant(`${DAY}T14:07:00`, `${DAY}T15:07:00`, IST), timeZone: IST },
      existing,
      { granularityMinutes: 30, limit: 6, notBefore: NOT_BEFORE },
    );
    for (const s of slots) {
      expect(["00", "30"]).toContain(hhmm(s.startUtc).slice(3));
    }
  });
});

describe("suggestAlternativeSlots() — edge cases", () => {
  it("rolls forward to the next day when the requested day is full", () => {
    const existing = [ev("full", `${DAY}T08:00:00`, `${DAY}T19:00:00`, USER_A)];
    const candidate = {
      ...toInstant(`${DAY}T14:00:00`, `${DAY}T15:00:00`, IST),
      timeZone: IST,
    };

    const slots = suggestAlternativeSlots(candidate, existing, {
      notBefore: NOT_BEFORE,
    });
    expect(slots.length).toBeGreaterThanOrEqual(2);
    expect(slots.every((s) => s.onLaterDay)).toBe(true);
    expect(slots[0].startIso.slice(0, 10)).toBe("2026-06-11");
  });

  it("ignores the event being rescheduled so it can keep its own slot", () => {
    const existing = [ev("mine", `${DAY}T14:00:00`, `${DAY}T15:00:00`, USER_A)];
    const candidate = {
      ...toInstant(`${DAY}T14:00:00`, `${DAY}T15:00:00`, IST),
      timeZone: IST,
    };

    const slots = suggestAlternativeSlots(candidate, existing, {
      ignoreEventId: "mine",
      notBefore: NOT_BEFORE,
    });
    expect(hhmm(slots[0].startUtc)).toBe("14:00");
  });

  it("never suggests a slot in the past", () => {
    const noon = toInstant(`${DAY}T12:00:00`, `${DAY}T12:30:00`, IST).startUtc;
    const candidate = {
      ...toInstant(`${DAY}T10:00:00`, `${DAY}T11:00:00`, IST),
      timeZone: IST,
    };

    const slots = suggestAlternativeSlots(candidate, [], {
      limit: 10,
      notBefore: noon,
    });
    for (const s of slots) {
      expect(s.startUtc).toBeGreaterThanOrEqual(noon);
    }
  });

  it("respects a custom working window", () => {
    const candidate = {
      ...toInstant(`${DAY}T14:00:00`, `${DAY}T15:00:00`, IST),
      timeZone: IST,
    };
    const slots = suggestAlternativeSlots(candidate, [], {
      workingHours: { start: "10:00", end: "12:00", days: [1, 2, 3, 4, 5, 6, 7] },
      limit: 20,
      notBefore: NOT_BEFORE,
    });
    for (const s of slots) {
      expect(hhmm(s.startUtc) >= "10:00").toBe(true);
      expect(hhmm(s.endUtc) <= "12:00").toBe(true);
    }
  });

  it("skips non-working weekdays", () => {
    // 2026-06-13 is a Saturday, 2026-06-14 a Sunday.
    const friday = "2026-06-12";
    const existing = [ev("full", `${friday}T00:00:00`, `${friday}T23:59:00`, USER_A)];
    const candidate = {
      ...toInstant(`${friday}T14:00:00`, `${friday}T15:00:00`, IST),
      timeZone: IST,
    };

    const slots = suggestAlternativeSlots(candidate, existing, {
      workingHours: { start: "09:00", end: "18:00", days: [1, 2, 3, 4, 5] },
      notBefore: toInstant(`${friday}T00:00:00`, `${friday}T00:00:01`, IST).startUtc,
    });
    // Must jump over the weekend to Monday 2026-06-15.
    expect(slots[0].startIso.slice(0, 10)).toBe("2026-06-15");
  });

  it("works when the requester's zone differs from the busy events' zone", () => {
    // Busy block authored in UTC, requester thinks in IST.
    const existing = [ev("u", `${DAY}T08:30:00`, `${DAY}T09:30:00`, USER_A, UTC)];
    const candidate = {
      ...toInstant(`${DAY}T14:00:00`, `${DAY}T15:00:00`, IST),
      timeZone: IST,
    };

    const slots = suggestAlternativeSlots(candidate, existing, {
      limit: 10,
      notBefore: NOT_BEFORE,
    });
    for (const s of slots) {
      expect(overlaps(s, existing[0])).toBe(false);
    }
  });

  it("returns an empty list for a non-positive duration", () => {
    const candidate = {
      ...toInstant(`${DAY}T14:00:00`, `${DAY}T15:00:00`, IST),
      timeZone: IST,
    };
    expect(
      suggestAlternativeSlots(candidate, [], {
        durationMinutes: 0,
        notBefore: NOT_BEFORE,
      }),
    ).toEqual([]);
  });

  it("returns no slots when the meeting cannot fit in the lookahead", () => {
    const candidate = {
      ...toInstant(`${DAY}T09:00:00`, `${DAY}T18:00:00`, IST),
      timeZone: IST,
    };
    // A 10-hour meeting cannot fit a 9-hour working window on any day.
    const slots = suggestAlternativeSlots(candidate, [], {
      durationMinutes: 600,
      notBefore: NOT_BEFORE,
    });
    expect(slots).toEqual([]);
  });
});
