import { describe, it, expect } from "vitest";
import {
  TimeError,
  durationMinutes,
  formatInZone,
  formatRangeForHumans,
  isValidTimeZone,
  localDayBounds,
  parseToUtcMillis,
  toInstant,
  wallClockOnDay,
} from "@/lib/time";

const IST = "Asia/Kolkata";
const NY = "America/New_York";
const UTC = "UTC";

describe("parseToUtcMillis()", () => {
  it("reads a zone-less string as wall-clock time in the fallback zone", () => {
    // 14:00 IST == 08:30 UTC
    const ms = parseToUtcMillis("2026-06-10T14:00:00", IST);
    expect(new Date(ms).toISOString()).toBe("2026-06-10T08:30:00.000Z");
  });

  it("lets an explicit offset win over the fallback zone", () => {
    const ms = parseToUtcMillis("2026-06-10T14:00:00+05:30", UTC);
    expect(new Date(ms).toISOString()).toBe("2026-06-10T08:30:00.000Z");
  });

  it("honours a trailing Z", () => {
    const ms = parseToUtcMillis("2026-06-10T08:30:00Z", IST);
    expect(new Date(ms).toISOString()).toBe("2026-06-10T08:30:00.000Z");
  });

  it("rejects unparseable input and unknown zones", () => {
    expect(() => parseToUtcMillis("not-a-date", IST)).toThrow(TimeError);
    expect(() => parseToUtcMillis("", IST)).toThrow(TimeError);
    expect(() => parseToUtcMillis("2026-06-10T14:00:00", "Mars/Olympus")).toThrow(TimeError);
  });
});

describe("toInstant()", () => {
  it("rejects a zero-length range", () => {
    expect(() => toInstant("2026-06-10T14:00:00", "2026-06-10T14:00:00", IST)).toThrow(TimeError);
  });

  it("rejects a reversed range", () => {
    expect(() => toInstant("2026-06-10T15:00:00", "2026-06-10T14:00:00", IST)).toThrow(TimeError);
  });

  it("computes duration correctly across a zone boundary", () => {
    const i = toInstant("2026-06-10T23:00:00", "2026-06-11T01:30:00", IST);
    expect(durationMinutes(i)).toBe(150);
  });
});

describe("isValidTimeZone()", () => {
  it("accepts real zones and rejects nonsense", () => {
    expect(isValidTimeZone(IST)).toBe(true);
    expect(isValidTimeZone(UTC)).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});

describe("daylight saving time", () => {
  // US DST begins 2026-03-08: 02:00 local jumps to 03:00, making a 23-hour day.
  const springForward = parseToUtcMillis("2026-03-08T12:00:00", NY);

  it("produces a 23-hour local day on the spring-forward date", () => {
    const { startUtc, endUtc } = localDayBounds(springForward, NY);
    expect((endUtc - startUtc) / 3_600_000).toBe(23);
  });

  // US DST ends 2026-11-01: 02:00 local repeats, making a 25-hour day.
  it("produces a 25-hour local day on the fall-back date", () => {
    const fallBack = parseToUtcMillis("2026-11-01T12:00:00", NY);
    const { startUtc, endUtc } = localDayBounds(fallBack, NY);
    expect((endUtc - startUtc) / 3_600_000).toBe(25);
  });

  it("keeps 09:00 local meaning 09:00 local on both sides of a transition", () => {
    const before = wallClockOnDay(parseToUtcMillis("2026-03-07T12:00:00", NY), NY, "09:00");
    const after = wallClockOnDay(springForward, NY, "09:00");

    expect(formatInZone(before, NY).slice(11, 16)).toBe("09:00");
    expect(formatInZone(after, NY).slice(11, 16)).toBe("09:00");
    // The absolute gap is 23 hours, not 24, precisely because of the shift.
    expect((after - before) / 3_600_000).toBe(23);
  });

  it("gives IST a stable 24-hour day, since India observes no DST", () => {
    const { startUtc, endUtc } = localDayBounds(parseToUtcMillis("2026-03-08T12:00:00", IST), IST);
    expect((endUtc - startUtc) / 3_600_000).toBe(24);
  });
});

describe("wallClockOnDay()", () => {
  it("resolves HH:mm against the correct local day", () => {
    const anchor = parseToUtcMillis("2026-06-10T23:30:00", IST);
    expect(formatInZone(wallClockOnDay(anchor, IST, "09:00"), IST)).toContain("2026-06-10T09:00");
  });

  it("accepts 24:00 as end-of-day", () => {
    const anchor = parseToUtcMillis("2026-06-10T12:00:00", IST);
    const midnight = wallClockOnDay(anchor, IST, "24:00");
    expect(formatInZone(midnight, IST)).toContain("2026-06-11T00:00");
  });

  it("rejects malformed and out-of-range times", () => {
    const anchor = parseToUtcMillis("2026-06-10T12:00:00", IST);
    expect(() => wallClockOnDay(anchor, IST, "9am")).toThrow(TimeError);
    expect(() => wallClockOnDay(anchor, IST, "25:00")).toThrow(TimeError);
    expect(() => wallClockOnDay(anchor, IST, "10:75")).toThrow(TimeError);
  });
});

describe("formatRangeForHumans()", () => {
  it("renders a same-day range once", () => {
    const i = toInstant("2026-06-10T14:00:00", "2026-06-10T15:00:00", IST);
    const text = formatRangeForHumans(i, IST);
    expect(text).toContain("2:00 PM");
    expect(text).toContain("3:00 PM");
    expect(text).toContain("10 Jun 2026");
  });

  it("renders the same instant differently in two zones", () => {
    const i = toInstant("2026-06-10T14:00:00", "2026-06-10T15:00:00", IST);
    expect(formatRangeForHumans(i, IST)).toContain("2:00 PM");
    expect(formatRangeForHumans(i, UTC)).toContain("8:30 AM");
  });

  it("spells out both dates for a range that crosses midnight", () => {
    const i = toInstant("2026-06-10T23:00:00", "2026-06-11T01:00:00", IST);
    expect(formatRangeForHumans(i, IST)).toMatch(/Jun.*Jun/);
  });
});
