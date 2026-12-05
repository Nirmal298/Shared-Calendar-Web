/**
 * Client-safe view helpers. No server imports, so this is safe in components.
 */
import { DateTime } from "luxon";
import type { PublicEventDto } from "./client-api";

export type ViewMode = "day" | "week";

export interface DayColumn {
  iso: string;
  label: string;
  weekday: string;
  dayNumber: string;
  isToday: boolean;
  startUtc: number;
  endUtc: number;
}

export function buildColumns(
  anchorIso: string,
  zone: string,
  mode: ViewMode,
): DayColumn[] {
  const anchor = DateTime.fromISO(anchorIso, { zone });
  const start = mode === "week" ? anchor.startOf("week") : anchor.startOf("day");
  const count = mode === "week" ? 7 : 1;
  const today = DateTime.now().setZone(zone).startOf("day");

  return Array.from({ length: count }, (_, i) => {
    const day = start.plus({ days: i });
    return {
      iso: day.toISODate()!,
      label: day.toFormat("ccc d LLL"),
      weekday: day.toFormat("ccc"),
      dayNumber: day.toFormat("d"),
      isToday: day.hasSame(today, "day"),
      startUtc: day.toUTC().toMillis(),
      endUtc: day.plus({ days: 1 }).toUTC().toMillis(),
    };
  });
}

export function rangeLabel(columns: DayColumn[], zone: string): string {
  if (columns.length === 0) return "";
  const first = DateTime.fromISO(columns[0].iso, { zone });
  const last = DateTime.fromISO(columns[columns.length - 1].iso, { zone });
  if (columns.length === 1) return first.toFormat("cccc, d LLLL yyyy");
  return first.hasSame(last, "month")
    ? `${first.toFormat("d")} – ${last.toFormat("d LLLL yyyy")}`
    : `${first.toFormat("d LLL")} – ${last.toFormat("d LLL yyyy")}`;
}

/** A positioned event box inside one day column. */
export interface PlacedEvent {
  event: PublicEventDto;
  /** 0–1 fraction of the day. */
  top: number;
  height: number;
  /** Lane packing for overlapping events. */
  lane: number;
  lanes: number;
  clippedStart: boolean;
  clippedEnd: boolean;
}

/**
 * Place a day's events, packing overlaps into side-by-side lanes.
 * Events are clipped to the column so a multi-day event renders sensibly.
 */
export function placeEvents(
  events: readonly PublicEventDto[],
  column: DayColumn,
): PlacedEvent[] {
  const dayMs = column.endUtc - column.startUtc;

  const inDay = events
    .filter((e) => e.startUtc < column.endUtc && e.endUtc > column.startUtc)
    .filter((e) => !e.allDay)
    .sort((a, b) => a.startUtc - b.startUtc || b.endUtc - a.endUtc);

  // Greedy lane assignment: reuse the first lane whose last event has ended.
  const laneEnds: number[] = [];
  const assigned = inDay.map((event) => {
    let lane = laneEnds.findIndex((end) => end <= event.startUtc);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(event.endUtc);
    } else {
      laneEnds[lane] = event.endUtc;
    }
    return { event, lane };
  });

  // Lane count is computed per overlap cluster so an isolated event stays wide.
  const clusters: { items: typeof assigned; lanes: number }[] = [];
  let current: typeof assigned = [];
  let clusterEnd = -Infinity;

  for (const item of assigned) {
    if (current.length > 0 && item.event.startUtc >= clusterEnd) {
      clusters.push({ items: current, lanes: maxLane(current) });
      current = [];
      clusterEnd = -Infinity;
    }
    current.push(item);
    clusterEnd = Math.max(clusterEnd, item.event.endUtc);
  }
  if (current.length > 0) clusters.push({ items: current, lanes: maxLane(current) });

  return clusters.flatMap(({ items, lanes }) =>
    items.map(({ event, lane }) => {
      const start = Math.max(event.startUtc, column.startUtc);
      const end = Math.min(event.endUtc, column.endUtc);
      return {
        event,
        top: (start - column.startUtc) / dayMs,
        height: Math.max((end - start) / dayMs, 0.012), // keep 15-min events tappable
        lane,
        lanes,
        clippedStart: event.startUtc < column.startUtc,
        clippedEnd: event.endUtc > column.endUtc,
      };
    }),
  );
}

function maxLane(items: { lane: number }[]): number {
  return items.reduce((m, i) => Math.max(m, i.lane + 1), 1);
}

export function allDayEvents(
  events: readonly PublicEventDto[],
  column: DayColumn,
): PublicEventDto[] {
  return events.filter(
    (e) => e.allDay && e.startUtc < column.endUtc && e.endUtc > column.startUtc,
  );
}

/** "2:30 PM" in the display zone. */
export function timeLabel(utc: number, zone: string): string {
  return DateTime.fromMillis(utc, { zone }).toFormat("h:mm a");
}

/** Round a DateTime to the next N-minute boundary. */
export function roundUpTo(dt: DateTime, minutes: number): DateTime {
  const remainder = dt.minute % minutes;
  const bumped = remainder === 0 && dt.second === 0
    ? dt
    : dt.plus({ minutes: minutes - remainder });
  return bumped.startOf("minute").set({ second: 0, millisecond: 0 });
}

/** Value for a <input type="datetime-local"> in a specific zone. */
export function toLocalInput(utc: number, zone: string): string {
  return DateTime.fromMillis(utc, { zone }).toFormat("yyyy-LL-dd'T'HH:mm");
}

/** Interpret a datetime-local value as wall-clock time in `zone`. */
export function fromLocalInput(value: string, zone: string): DateTime {
  return DateTime.fromISO(value, { zone });
}

export const COMMON_ZONES = [
  "Asia/Kolkata",
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
];
