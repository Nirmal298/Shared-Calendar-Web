"use client";

import { useEffect, useState } from "react";

/**
 * Google Sign-In entry point.
 *
 * The browser's own IANA zone is captured and handed to the OAuth flow so that
 * the very first event a user books is interpreted in their real local time
 * rather than a server default.
 */
export function SignIn({ authError }: { authError?: string }) {
  const [tz, setTz] = useState("");

  useEffect(() => {
    setTz(Intl.DateTimeFormat().resolvedOptions().timeZone ?? "");
  }, []);

  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-7 shadow-sm">
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-accent text-base font-bold text-white">
          SC
        </span>

        <h1 className="mt-4 text-xl font-semibold">Shared Team Calendar</h1>
        <p className="mt-1.5 text-[14px] leading-relaxed text-ink-soft">
          One shared Google Calendar for the whole team, with timezone-aware
          conflict detection and automatic suggestions when two people want the
          same slot.
        </p>

        {authError && (
          <p className="mt-4 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[13px] text-danger">
            {authError}
          </p>
        )}

        <a
          href={`/api/auth/login?tz=${encodeURIComponent(tz)}`}
          className="mt-5 flex w-full items-center justify-center gap-2.5 rounded-lg border border-line bg-surface px-4 py-2.5 text-sm font-semibold transition-colors hover:bg-canvas"
        >
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
            <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.2 17.6 9.5 24 9.5z" />
            <path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.4c-.5 2.9-2.2 5.3-4.6 7l7.6 5.9c4.4-4.1 6.7-10.1 6.7-17.4z" />
            <path fill="#FBBC05" d="M10.4 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C.9 16.5 0 20.1 0 24s.9 7.5 2.6 10.8l7.8-6.1z" />
            <path fill="#34A853" d="M24 48c6.2 0 11.5-2.1 15.3-5.6l-7.6-5.9c-2.1 1.4-4.8 2.3-7.7 2.3-6.4 0-11.7-3.7-13.6-9.1l-7.8 6.1C6.5 42.6 14.6 48 24 48z" />
          </svg>
          Continue with Google
        </a>

        <ul className="mt-5 space-y-1.5 text-[12px] text-ink-faint">
          <li>• Your Google account is used only to read and write the shared calendar.</li>
          <li>• Every booking is attributed to you — no shared passwords.</li>
          <li>• Natural-language scheduling lives in Claude, not here.</li>
        </ul>
      </div>
    </main>
  );
}
