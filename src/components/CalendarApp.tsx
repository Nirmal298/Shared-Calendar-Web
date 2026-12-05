"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DateTime } from "luxon";
import Link from "next/link";
import {
  ApiError,
  type MeDto,
  type PublicEventDto,
  api,
} from "@/lib/client-api";
import { type ViewMode, buildColumns, rangeLabel } from "@/lib/view";
import { WeekGrid } from "./WeekGrid";
import { EventModal, type ModalSeed } from "./EventModal";

const POLL_INTERVAL_MS = 10_000;

interface Props {
  me: MeDto;
}

/**
 * The calendar shell.
 *
 * Live reflection is handled by polling on a short interval, paused while the
 * tab is hidden and resumed immediately on focus. That is what makes an event
 * booked by Claude, or edited directly in Google Calendar, appear here within
 * seconds without a page reload. A manual Refresh is always available too.
 *
 * NOTE: by design this application contains NO chat, assistant or
 * natural-language input of any kind. All conversational scheduling happens in
 * Claude via the MCP server; this surface is a visual calendar only.
 */
export function CalendarApp({ me }: Props) {
  const zone = me.user?.timeZone ?? "Asia/Kolkata";
  const workingHours = me.workingHours ?? { start: "09:00", end: "18:00" };

  const [mode, setMode] = useState<ViewMode>("week");
  const [anchor, setAnchor] = useState(() => DateTime.now().setZone(zone).toISODate()!);
  const [events, setEvents] = useState<PublicEventDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [modal, setModal] = useState<ModalSeed | null>(null);
  const [highlightIds, setHighlightIds] = useState<Set<string>>(new Set());

  const columns = useMemo(() => buildColumns(anchor, zone, mode), [anchor, zone, mode]);
  const signature = useRef<string>("");

  const windowBounds = useMemo(() => {
    if (columns.length === 0) return null;
    return {
      timeMin: DateTime.fromMillis(columns[0].startUtc, { zone }).toISO()!,
      timeMax: DateTime.fromMillis(columns[columns.length - 1].endUtc, { zone }).toISO()!,
    };
  }, [columns, zone]);

  const load = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!windowBounds) return;
      if (opts.silent) setRefreshing(true);
      else setLoading(true);

      try {
        const result = await api.listEvents(
          windowBounds.timeMin,
          windowBounds.timeMax,
          zone,
        );
        setError(null);
        setLastSync(result.fetchedAt);

        // Detect what changed since the previous poll so external edits —
        // from Claude or from Google Calendar itself — visibly announce
        // themselves instead of silently appearing.
        const next = new Map(result.events.map((e) => [e.id, e]));
        const nextSignature = [...next.values()]
          .map((e) => `${e.id}:${e.startUtc}:${e.endUtc}:${e.title}`)
          .sort()
          .join("|");

        if (signature.current && signature.current !== nextSignature) {
          const previous = new Map(events.map((e) => [e.id, e]));
          const changed = new Set<string>();
          for (const [id, e] of next) {
            const before = previous.get(id);
            if (
              !before ||
              before.startUtc !== e.startUtc ||
              before.endUtc !== e.endUtc ||
              before.title !== e.title
            ) {
              changed.add(id);
            }
          }
          if (changed.size > 0) {
            setHighlightIds(changed);
            setTimeout(() => setHighlightIds(new Set()), 3000);
          }
        }

        signature.current = nextSignature;
        setEvents(result.events);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setError("Your session has expired. Sign in again to reload the calendar.");
        } else {
          setError(err instanceof Error ? err.message : "Could not load the calendar.");
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    // `events` is intentionally read via closure for the diff only; adding it
    // to the dependency list would restart the poll on every successful fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [windowBounds, zone],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while visible; refresh instantly when the tab regains focus.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (timer) return;
      timer = setInterval(() => void load({ silent: true }), POLL_INTERVAL_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        void load({ silent: true });
        start();
      }
    };

    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onVisibility);

    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
    };
  }, [load]);

  const shift = (direction: -1 | 1) => {
    const unit = mode === "week" ? { weeks: direction } : { days: direction };
    setAnchor(DateTime.fromISO(anchor, { zone }).plus(unit).toISODate()!);
  };

  const owners = useMemo(() => {
    const map = new Map<string, { name: string; color: string; count: number }>();
    for (const e of events) {
      const key = e.ownerEmail.toLowerCase();
      const existing = map.get(key);
      if (existing) existing.count++;
      else
        map.set(key, {
          name: e.isMine ? "You" : e.ownerName ?? e.ownerEmail,
          color: e.ownerColor,
          count: 1,
        });
    }
    return [...map.entries()].map(([email, v]) => ({ email, ...v }));
  }, [events]);

  const afterSave = (event: PublicEventDto) => {
    setModal(null);
    setHighlightIds(new Set([event.id]));
    setTimeout(() => setHighlightIds(new Set()), 3000);
    void load({ silent: true });
  };

  return (
    <div className="flex h-dvh flex-col gap-3 p-3 sm:p-4">
      <Header
        me={me}
        lastSync={lastSync}
        refreshing={refreshing}
        onRefresh={() => void load({ silent: true })}
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded-lg border border-line bg-surface p-0.5">
          <IconButton label="Previous" onClick={() => shift(-1)}>
            <path d="M12 4l-6 6 6 6" />
          </IconButton>
          <button
            type="button"
            onClick={() => setAnchor(DateTime.now().setZone(zone).toISODate()!)}
            className="rounded-md px-2.5 py-1.5 text-sm font-medium text-ink-soft transition-colors hover:bg-canvas"
          >
            Today
          </button>
          <IconButton label="Next" onClick={() => shift(1)}>
            <path d="M8 4l6 6-6 6" />
          </IconButton>
        </div>

        <h2 className="text-base font-semibold sm:text-lg">{rangeLabel(columns, zone)}</h2>

        <div className="ml-auto flex items-center gap-2">
          <div className="flex rounded-lg border border-line bg-surface p-0.5">
            {(["day", "week"] as ViewMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`rounded-md px-3 py-1.5 text-sm font-medium capitalize transition-colors ${
                  mode === m ? "bg-accent text-white" : "text-ink-soft hover:bg-canvas"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() =>
              setModal({
                mode: "create",
                startUtc: nextRoundHour(zone),
                endUtc: nextRoundHour(zone) + 3_600_000,
              })
            }
            className="rounded-lg bg-accent px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent/90"
          >
            + New event
          </button>
        </div>
      </div>

      {owners.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-soft">
          <span className="font-medium text-ink-faint">Booked by:</span>
          {owners.map((o) => (
            <span key={o.email} className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: o.color }} />
              {o.name}
              <span className="text-ink-faint">({o.count})</span>
            </span>
          ))}
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[13px] text-danger">
          <span>{error}</span>
          <a href="/api/auth/login" className="shrink-0 font-semibold underline">
            Sign in again
          </a>
        </div>
      )}

      {loading ? (
        <div className="flex flex-1 items-center justify-center rounded-xl border border-line bg-surface text-sm text-ink-faint">
          Loading the shared calendar…
        </div>
      ) : (
        <WeekGrid
          columns={columns}
          events={events}
          zone={zone}
          workingHours={workingHours}
          highlightIds={highlightIds}
          onSelectEvent={(event) => setModal({ mode: "edit", event })}
          onSelectSlot={(startUtc, endUtc) => setModal({ mode: "create", startUtc, endUtc })}
        />
      )}

      {modal && (
        <EventModal
          seed={modal}
          zone={zone}
          onClose={() => setModal(null)}
          onSaved={afterSave}
          onDeleted={() => {
            setModal(null);
            void load({ silent: true });
          }}
        />
      )}
    </div>
  );
}

function Header({
  me,
  lastSync,
  refreshing,
  onRefresh,
}: {
  me: MeDto;
  lastSync: number | null;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <header className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2.5">
      <div className="flex items-center gap-2.5">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-accent text-sm font-bold text-white">
          SC
        </span>
        <div>
          <h1 className="text-sm font-semibold leading-tight">Shared Team Calendar</h1>
          <p className="text-[11px] leading-tight text-ink-faint">
            {me.user?.timeZone} · conflict detection on
          </p>
        </div>
      </div>

      <div className="ml-auto flex flex-wrap items-center gap-2">
        <span className="hidden text-[11px] text-ink-faint sm:inline">
          {lastSync
            ? `Synced ${DateTime.fromMillis(lastSync).toRelative({ style: "short" })}`
            : "Not synced yet"}
        </span>

        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[13px] font-medium text-ink-soft transition-colors hover:bg-canvas disabled:opacity-60"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 20 20"
            fill="none"
            className={refreshing ? "animate-spin" : ""}
            aria-hidden
          >
            <path
              d="M16.5 10a6.5 6.5 0 1 1-1.9-4.6M16 3v3.5h-3.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Refresh
        </button>

        <Link
          href="/connect"
          className="rounded-lg border border-line px-2.5 py-1.5 text-[13px] font-medium text-ink-soft transition-colors hover:bg-canvas"
        >
          Connect Claude
        </Link>

        <div className="flex items-center gap-2 border-l border-line pl-2">
          {me.user?.picture ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={me.user.picture}
              alt=""
              className="h-7 w-7 rounded-full"
              referrerPolicy="no-referrer"
            />
          ) : (
            <span
              className="grid h-7 w-7 place-items-center rounded-full text-[11px] font-bold text-white"
              style={{ backgroundColor: me.user?.color }}
            >
              {(me.user?.name ?? me.user?.email ?? "?").charAt(0).toUpperCase()}
            </span>
          )}
          <div className="hidden leading-tight sm:block">
            <div className="text-[12px] font-medium">{me.user?.name ?? me.user?.email}</div>
            <a href="/api/auth/logout" className="text-[11px] text-ink-faint hover:underline">
              Sign out
            </a>
          </div>
        </div>
      </div>
    </header>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="rounded-md p-1.5 text-ink-soft transition-colors hover:bg-canvas"
    >
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden>
        <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {children}
        </g>
      </svg>
    </button>
  );
}

function nextRoundHour(zone: string): number {
  return DateTime.now().setZone(zone).plus({ hours: 1 }).startOf("hour").toMillis();
}
