"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { DateTime } from "luxon";
import type { PublicEventDto } from "@/lib/client-api";
import {
  type DayColumn,
  allDayEvents,
  placeEvents,
  timeLabel,
} from "@/lib/view";

interface Props {
  columns: DayColumn[];
  events: PublicEventDto[];
  zone: string;
  workingHours: { start: string; end: string };
  highlightIds: Set<string>;
  onSelectEvent: (event: PublicEventDto) => void;
  onSelectSlot: (startUtc: number, endUtc: number) => void;
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);

export function WeekGrid({
  columns,
  events,
  zone,
  workingHours,
  highlightIds,
  onSelectEvent,
  onSelectSlot,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasScrolled = useRef(false);

  // Open on the working day rather than midnight, but never fight the user
  // after their first scroll.
  useEffect(() => {
    if (hasScrolled.current || !scrollRef.current) return;
    const startHour = Number(workingHours.start.split(":")[0]) || 9;
    const rowHeight = parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--hour-height"),
    ) || 52;
    scrollRef.current.scrollTop = Math.max(0, (startHour - 1) * rowHeight);
    hasScrolled.current = true;
  }, [workingHours.start]);

  const nowOffset = useNowOffset(zone);
  const [workStartPct, workEndPct] = useMemo(() => {
    const toPct = (hhmm: string) => {
      const [h, m] = hhmm.split(":").map(Number);
      return ((h * 60 + m) / 1440) * 100;
    };
    return [toPct(workingHours.start), toPct(workingHours.end)];
  }, [workingHours]);

  const anyAllDay = columns.some((c) => allDayEvents(events, c).length > 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-surface">
      {/* Day headers */}
      <div
        className="grid shrink-0 border-b border-line bg-surface"
        style={{ gridTemplateColumns: `var(--gutter-width) repeat(${columns.length}, minmax(0, 1fr))` }}
      >
        <div className="border-r border-line" />
        {columns.map((col) => (
          <div
            key={col.iso}
            className={`border-r border-line px-2 py-2 text-center last:border-r-0 ${
              col.isToday ? "bg-accent-soft" : ""
            }`}
          >
            <div className="text-[11px] font-medium uppercase tracking-wide text-ink-faint">
              {col.weekday}
            </div>
            <div
              className={`text-lg font-semibold leading-tight ${
                col.isToday ? "text-accent" : "text-ink"
              }`}
            >
              {col.dayNumber}
            </div>
          </div>
        ))}
      </div>

      {/* All-day band */}
      {anyAllDay && (
        <div
          className="grid shrink-0 border-b border-line bg-canvas/60"
          style={{ gridTemplateColumns: `var(--gutter-width) repeat(${columns.length}, minmax(0, 1fr))` }}
        >
          <div className="border-r border-line px-1 py-1 text-right text-[10px] font-medium uppercase text-ink-faint">
            All day
          </div>
          {columns.map((col) => (
            <div key={col.iso} className="min-h-[28px] space-y-1 border-r border-line p-1 last:border-r-0">
              {allDayEvents(events, col).map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => onSelectEvent(e)}
                  title={`${e.title} — ${e.ownerName ?? e.ownerEmail} (all-day events never block bookings)`}
                  className="block w-full truncate rounded px-1.5 py-0.5 text-left text-[11px] font-medium text-white"
                  style={{ backgroundColor: e.ownerColor }}
                >
                  {e.title}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Time grid */}
      <div ref={scrollRef} className="scroll-shadow min-h-0 flex-1 overflow-y-auto">
        <div
          className="relative grid"
          style={{ gridTemplateColumns: `var(--gutter-width) repeat(${columns.length}, minmax(0, 1fr))` }}
        >
          {/* Hour gutter */}
          <div className="border-r border-line">
            {HOURS.map((h) => (
              <div key={h} className="hour-row relative border-b border-line/70">
                <span className="absolute -top-2 right-2 text-[11px] tabular-nums text-ink-faint">
                  {h === 0 ? "" : DateTime.fromObject({ hour: h }).toFormat("h a")}
                </span>
              </div>
            ))}
          </div>

          {/* Day columns */}
          {columns.map((col) => {
            const placed = placeEvents(events, col);
            return (
              <div key={col.iso} className="relative border-r border-line last:border-r-0">
                {/* Working-hours shading makes bookable time obvious at a glance */}
                <div
                  className="pointer-events-none absolute inset-x-0 bg-accent-soft/40"
                  style={{ top: `${workStartPct}%`, height: `${workEndPct - workStartPct}%` }}
                />

                {HOURS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    aria-label={`Create an event at ${DateTime.fromObject({ hour: h }).toFormat("h a")} on ${col.label}`}
                    onClick={() => {
                      const start = col.startUtc + h * 3_600_000;
                      onSelectSlot(start, start + 3_600_000);
                    }}
                    className="hour-row block w-full border-b border-line/70 transition-colors hover:bg-accent-soft/70"
                  />
                ))}

                {/* Current-time indicator */}
                {col.isToday && nowOffset !== null && (
                  <div
                    className="pointer-events-none absolute inset-x-0 z-20 flex items-center"
                    style={{ top: `${nowOffset * 100}%` }}
                  >
                    <span className="-ml-1 h-2 w-2 rounded-full bg-danger" />
                    <span className="h-px flex-1 bg-danger" />
                  </div>
                )}

                {/* Events */}
                {placed.map(({ event, top, height, lane, lanes, clippedStart, clippedEnd }) => {
                  const width = 100 / lanes;
                  return (
                    <button
                      key={`${event.id}-${col.iso}`}
                      type="button"
                      onClick={() => onSelectEvent(event)}
                      className={`absolute z-10 overflow-hidden rounded-md border-l-[3px] px-1.5 py-1 text-left shadow-sm transition-shadow hover:shadow-md ${
                        highlightIds.has(event.id) ? "just-updated" : ""
                      }`}
                      style={{
                        top: `${top * 100}%`,
                        height: `calc(${height * 100}% - 2px)`,
                        left: `calc(${lane * width}% + 2px)`,
                        width: `calc(${width}% - 4px)`,
                        backgroundColor: `${event.ownerColor}1a`,
                        borderLeftColor: event.ownerColor,
                        borderTopLeftRadius: clippedStart ? 0 : undefined,
                        borderBottomLeftRadius: clippedEnd ? 0 : undefined,
                      }}
                      title={`${event.title}\n${timeLabel(event.startUtc, zone)} – ${timeLabel(
                        event.endUtc,
                        zone,
                      )}\nBooked by ${event.ownerName ?? event.ownerEmail}`}
                    >
                      <div className="truncate text-[12px] font-semibold leading-tight text-ink">
                        {event.title}
                      </div>
                      <div className="truncate text-[11px] leading-tight text-ink-soft">
                        {timeLabel(event.startUtc, zone)}
                      </div>
                      <div
                        className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate rounded-full px-1.5 text-[10px] font-medium text-white"
                        style={{ backgroundColor: event.ownerColor }}
                      >
                        {event.isMine ? "You" : (event.ownerName ?? event.ownerEmail).split("@")[0]}
                      </div>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Fraction of the current day elapsed in the display zone, refreshed each minute. */
function useNowOffset(zone: string): number | null {
  const [offset, setOffset] = useState<number | null>(null);

  useEffect(() => {
    const tick = () => {
      const now = DateTime.now().setZone(zone);
      setOffset((now.hour * 60 + now.minute) / 1440);
    };
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [zone]);

  return offset;
}
