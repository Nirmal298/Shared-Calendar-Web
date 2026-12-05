"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DateTime } from "luxon";
import {
  ApiError,
  type ConflictDto,
  type PublicEventDto,
  type SuggestionDto,
  api,
} from "@/lib/client-api";
import { COMMON_ZONES, fromLocalInput, toLocalInput } from "@/lib/view";

export interface ModalSeed {
  mode: "create" | "edit";
  event?: PublicEventDto;
  startUtc?: number;
  endUtc?: number;
}

interface Props {
  seed: ModalSeed;
  zone: string;
  onClose: () => void;
  onSaved: (event: PublicEventDto) => void;
  onDeleted: (id: string) => void;
}

/**
 * Create / edit / delete dialog.
 *
 * The conflict warning is live: whenever the time fields settle, the dialog
 * asks the backend's read-only /api/availability endpoint, so the user sees
 * who holds a clashing slot — and can take an alternative in one click —
 * before ever pressing Save.
 */
export function EventModal({ seed, zone, onClose, onSaved, onDeleted }: Props) {
  const isEdit = seed.mode === "edit" && seed.event;

  const [title, setTitle] = useState(seed.event?.title ?? "");
  const [description, setDescription] = useState(seed.event?.description ?? "");
  const [timeZone, setTimeZone] = useState(seed.event?.timeZone ?? zone);
  const [start, setStart] = useState(() =>
    toLocalInput(seed.event?.startUtc ?? seed.startUtc ?? Date.now(), seed.event?.timeZone ?? zone),
  );
  const [end, setEnd] = useState(() =>
    toLocalInput(
      seed.event?.endUtc ?? seed.endUtc ?? Date.now() + 3_600_000,
      seed.event?.timeZone ?? zone,
    ),
  );

  const [checking, setChecking] = useState(false);
  const [conflict, setConflict] = useState<ConflictDto | null>(null);
  const [suggestions, setSuggestions] = useState<SuggestionDto[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeError, setTimeError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const checkToken = useRef(0);

  // Close on Escape; trap initial focus on the title field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    dialogRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const validateTimes = useCallback((): boolean => {
    const s = fromLocalInput(start, timeZone);
    const e = fromLocalInput(end, timeZone);
    if (!s.isValid || !e.isValid) {
      setTimeError("Enter a valid start and end time.");
      return false;
    }
    if (e <= s) {
      setTimeError("The end time must be after the start time.");
      return false;
    }
    setTimeError(null);
    return true;
  }, [start, end, timeZone]);

  /** Debounced availability probe. Stale responses are discarded by token. */
  useEffect(() => {
    if (!validateTimes()) {
      setConflict(null);
      setSuggestions([]);
      return;
    }

    const token = ++checkToken.current;
    const handle = setTimeout(async () => {
      setChecking(true);
      try {
        const result = await api.checkAvailability({
          startIso: fromLocalInput(start, timeZone).toISO()!,
          endIso: fromLocalInput(end, timeZone).toISO()!,
          timeZone,
          ignoreEventId: isEdit ? seed.event!.id : undefined,
        });
        if (token !== checkToken.current) return; // a newer check superseded this
        setConflict(result.conflict);
        setSuggestions(result.suggestions ?? []);
      } catch (err) {
        if (token === checkToken.current) {
          setConflict(null);
          setSuggestions([]);
          if (err instanceof ApiError && err.status === 401) {
            setError("Your session expired. Sign in again to continue.");
          }
        }
      } finally {
        if (token === checkToken.current) setChecking(false);
      }
    }, 450);

    return () => clearTimeout(handle);
  }, [start, end, timeZone, isEdit, seed.event, validateTimes]);

  const applySuggestion = (s: SuggestionDto) => {
    setTimeZone(s.timeZone);
    setStart(toLocalInput(s.startUtc, s.timeZone));
    setEnd(toLocalInput(s.endUtc, s.timeZone));
  };

  const save = async (force = false) => {
    if (!title.trim()) {
      setError("Give the event a title.");
      return;
    }
    if (!validateTimes()) return;

    setSaving(true);
    setError(null);
    try {
      const payload = {
        title: title.trim(),
        startIso: fromLocalInput(start, timeZone).toISO()!,
        endIso: fromLocalInput(end, timeZone).toISO()!,
        timeZone,
        description: description.trim() || undefined,
        force,
      };

      const result = isEdit
        ? await api.updateEvent(seed.event!.id, payload)
        : await api.createEvent(payload);

      onSaved(result.event);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflict(err.conflict ?? null);
        setSuggestions(err.suggestions ?? []);
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : "Could not save the event.");
      }
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!isEdit) return;
    setSaving(true);
    setError(null);
    try {
      await api.deleteEvent(seed.event!.id);
      onDeleted(seed.event!.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the event.");
      setSaving(false);
    }
  };

  const duration = (() => {
    const s = fromLocalInput(start, timeZone);
    const e = fromLocalInput(end, timeZone);
    if (!s.isValid || !e.isValid || e <= s) return null;
    const mins = Math.round(e.diff(s).as("minutes"));
    return mins >= 60
      ? `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ""}`
      : `${mins}m`;
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isEdit ? "Edit event" : "New event"}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={dialogRef}
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-surface shadow-2xl sm:rounded-2xl"
      >
        <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-base font-semibold">
            {isEdit ? "Edit event" : "New event"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1.5 text-ink-faint transition-colors hover:bg-canvas hover:text-ink"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
              <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="space-y-4 px-5 py-4">
          <Field label="Title">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Design sync"
              maxLength={300}
              className="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Starts">
              <input
                type="datetime-local"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                className="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
              />
            </Field>
            <Field label={`Ends${duration ? ` · ${duration}` : ""}`}>
              <input
                type="datetime-local"
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                className="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
              />
            </Field>
          </div>

          <Field label="Time zone">
            <select
              value={timeZone}
              onChange={(e) => setTimeZone(e.target.value)}
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
            >
              {[...new Set([timeZone, zone, ...COMMON_ZONES])].map((tz) => (
                <option key={tz} value={tz}>
                  {tz} ({DateTime.now().setZone(tz).toFormat("ZZZZ")})
                </option>
              ))}
            </select>
          </Field>

          <Field label="Description (optional)">
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              maxLength={4000}
              className="w-full resize-y rounded-lg border border-line px-3 py-2 text-sm outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
          </Field>

          {timeError && <Notice tone="danger">{timeError}</Notice>}

          {checking && !timeError && (
            <p className="flex items-center gap-2 text-xs text-ink-faint">
              <Spinner /> Checking the shared calendar…
            </p>
          )}

          {!checking && !timeError && !conflict && (
            <Notice tone="good">That slot is free on the shared calendar.</Notice>
          )}

          {conflict && (
            <div className="space-y-2.5 rounded-lg border border-warn/30 bg-warn-soft p-3">
              <div className="flex gap-2">
                <svg width="16" height="16" viewBox="0 0 20 20" className="mt-0.5 shrink-0 text-warn" aria-hidden>
                  <path
                    d="M10 2.5l8 14H2l8-14zM10 8v4M10 14.2v.3"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                </svg>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-warn">Scheduling conflict</p>
                  <p className="mt-0.5 text-[13px] leading-snug text-ink-soft">
                    {conflict.message}
                  </p>
                </div>
              </div>

              <ul className="space-y-1">
                {conflict.conflicts.map((c) => (
                  <li
                    key={c.eventId}
                    className="flex flex-wrap items-center gap-x-2 rounded-md bg-surface/70 px-2 py-1 text-[12px]"
                  >
                    <span className="font-medium">{c.title}</span>
                    <span className="text-ink-faint">
                      {DateTime.fromMillis(c.startUtc, { zone: timeZone }).toFormat("h:mm a")} –{" "}
                      {DateTime.fromMillis(c.endUtc, { zone: timeZone }).toFormat("h:mm a")}
                    </span>
                    <span className="rounded-full bg-ink/5 px-1.5 text-[11px] text-ink-soft">
                      {c.ownerName ?? c.ownerEmail}
                    </span>
                    {c.crossUser && (
                      <span className="rounded-full bg-warn/15 px-1.5 text-[11px] font-medium text-warn">
                        another user
                      </span>
                    )}
                  </li>
                ))}
              </ul>

              {suggestions.length > 0 && (
                <div>
                  <p className="mb-1.5 text-[12px] font-medium text-ink-soft">
                    Free alternatives — click one to use it:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {suggestions.map((s) => (
                      <button
                        key={s.startIso}
                        type="button"
                        onClick={() => applySuggestion(s)}
                        className="rounded-full border border-accent/40 bg-surface px-2.5 py-1 text-[12px] font-medium text-accent transition-colors hover:bg-accent hover:text-white"
                      >
                        {s.label}
                        {s.onLaterDay && " ·  later day"}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {error && <Notice tone="danger">{error}</Notice>}
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          {isEdit && (
            <button
              type="button"
              onClick={remove}
              disabled={saving}
              className="rounded-lg px-3 py-2 text-sm font-medium text-danger transition-colors hover:bg-danger-soft disabled:opacity-50"
            >
              Delete
            </button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-2 text-sm font-medium text-ink-soft transition-colors hover:bg-canvas"
            >
              Cancel
            </button>
            {conflict && (
              <button
                type="button"
                onClick={() => save(true)}
                disabled={saving || Boolean(timeError)}
                title="Create the event even though it overlaps. The override is recorded in the conflict log."
                className="rounded-lg border border-warn/40 px-3 py-2 text-sm font-medium text-warn transition-colors hover:bg-warn-soft disabled:opacity-50"
              >
                Book anyway
              </button>
            )}
            <button
              type="button"
              onClick={() => save(false)}
              disabled={saving || Boolean(timeError) || Boolean(conflict)}
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving && <Spinner light />}
              {isEdit ? "Save changes" : "Create event"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-medium text-ink-soft">{label}</span>
      {children}
    </label>
  );
}

function Notice({
  tone,
  children,
}: {
  tone: "good" | "danger";
  children: React.ReactNode;
}) {
  const styles =
    tone === "good"
      ? "border-good/25 bg-good-soft text-good"
      : "border-danger/25 bg-danger-soft text-danger";
  return (
    <p className={`rounded-lg border px-3 py-2 text-[13px] font-medium ${styles}`}>
      {children}
    </p>
  );
}

function Spinner({ light }: { light?: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      className={`animate-spin ${light ? "text-white" : "text-ink-faint"}`}
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" fill="none" opacity="0.25" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" fill="none" strokeLinecap="round" />
    </svg>
  );
}
