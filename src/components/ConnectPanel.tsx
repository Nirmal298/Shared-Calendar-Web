"use client";

import { useState } from "react";
import { DateTime } from "luxon";
import { api } from "@/lib/client-api";

interface Props {
  email: string;
  endpoint: string;
  pathEndpointBase: string;
  hasKey: boolean;
  keyCreatedAt: string | null;
  keyLastUsedAt: string | null;
}

/**
 * Issues and displays the user-scoped MCP bearer key.
 *
 * The plaintext key exists only in this component's state for the lifetime of
 * the page view. It is never persisted client-side and never stored on the
 * server — only a SHA-256 hash is kept, so a database dump yields nothing
 * usable.
 */
export function ConnectPanel({
  email,
  endpoint,
  pathEndpointBase,
  hasKey,
  keyCreatedAt,
  keyLastUsedAt,
}: Props) {
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exists, setExists] = useState(hasKey);

  const mint = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.mintKey();
      setKey(result.apiKey);
      setExists(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate a key.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.revokeKey();
      setKey(null);
      setExists(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke the key.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-6 space-y-5">
      <Section step={1} title="Generate your personal key">
        <p className="text-[13px] leading-relaxed text-ink-soft">
          This key identifies you to the calendar server. It is shown once and
          cannot be recovered — generate a new one if you lose it, which
          immediately revokes the old key.
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={mint}
            disabled={busy}
            className="rounded-lg bg-accent px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent/90 disabled:opacity-60"
          >
            {exists ? "Generate a new key" : "Generate key"}
          </button>
          {exists && (
            <button
              type="button"
              onClick={revoke}
              disabled={busy}
              className="rounded-lg px-3 py-2 text-sm font-medium text-danger transition-colors hover:bg-danger-soft disabled:opacity-60"
            >
              Revoke
            </button>
          )}
          {exists && !key && (
            <span className="text-[12px] text-ink-faint">
              A key is active
              {keyCreatedAt
                ? ` since ${DateTime.fromISO(keyCreatedAt).toFormat("d LLL yyyy")}`
                : ""}
              {keyLastUsedAt
                ? ` · last used ${DateTime.fromISO(keyLastUsedAt).toRelative()}`
                : " · never used"}
              .
            </span>
          )}
        </div>

        {error && (
          <p className="mt-2 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[13px] text-danger">
            {error}
          </p>
        )}

        {key && (
          <div className="mt-3 rounded-lg border border-good/30 bg-good-soft p-3">
            <p className="text-[12px] font-semibold text-good">
              Copy this now — it will not be shown again.
            </p>
            <CopyBox value={key} />
          </div>
        )}
      </Section>

      <Section step={2} title="Add the connector in Claude">
        <ol className="space-y-2.5 text-[13px] leading-relaxed text-ink-soft">
          <li>
            <strong className="text-ink">1.</strong> In claude.ai open{" "}
            <em>Settings → Connectors → Add custom connector</em>. In Claude
            Desktop the same option lives under{" "}
            <em>Settings → Connectors</em>.
          </li>
          <li>
            <strong className="text-ink">2.</strong> Name it{" "}
            <code className="rounded bg-ink/5 px-1 py-0.5 text-[12px]">Shared Calendar</code>{" "}
            and paste this Remote MCP server URL:
            <CopyBox value={endpoint} />
          </li>
          <li>
            <strong className="text-ink">3.</strong> Under the advanced or
            headers section, add the authorization header:
            <CopyBox value={`Authorization: Bearer ${key ?? "<your key>"}`} />
          </li>
          <li>
            <strong className="text-ink">4.</strong> Save, then enable the
            connector in a new chat. Claude will list seven calendar tools.
          </li>
        </ol>

        <details className="mt-3 rounded-lg border border-line bg-canvas/60 p-3">
          <summary className="cursor-pointer text-[13px] font-medium">
            If your Claude client cannot add a custom header
          </summary>
          <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
            Use the URL form instead, which carries the key in the path. It is
            the same user-scoped credential and can be revoked the same way,
            but prefer the header form where it is available — URLs are more
            likely to end up in logs.
          </p>
          <CopyBox value={`${pathEndpointBase}/${key ?? "<your key>"}`} />
        </details>
      </Section>

      <Section step={3} title="Try it by voice">
        <p className="text-[13px] leading-relaxed text-ink-soft">
          Open a Claude chat, turn on dictation, and say something like:
        </p>
        <ul className="mt-2 space-y-1.5">
          {[
            "Schedule a one-hour design sync tomorrow at 3 PM IST.",
            "Move my architecture review to 4:30 PM today.",
            "Cancel the design sync tomorrow at 3 PM.",
            "What's on the shared calendar this week?",
          ].map((example) => (
            <li
              key={example}
              className="rounded-lg border border-line bg-surface px-3 py-2 text-[13px] italic text-ink-soft"
            >
              “{example}”
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[12px] leading-relaxed text-ink-faint">
          If the slot clashes with someone else&apos;s booking, Claude will say
          who holds it and offer free alternatives. Pick one and it books that
          instead — the change appears on this calendar within a few seconds.
        </p>
      </Section>

      <p className="rounded-lg border border-line bg-canvas px-3 py-2.5 text-[12px] leading-relaxed text-ink-faint">
        Security: the key is user-scoped to{" "}
        <strong className="font-medium text-ink-soft">{email}</strong>. The
        server stores only its SHA-256 hash and uses it to look up your own
        Google authorisation, which is itself encrypted at rest. No Google
        password or token is ever shared between users.
      </p>
    </div>
  );
}

function Section({
  step,
  title,
  children,
}: {
  step: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-line bg-surface p-4 sm:p-5">
      <h2 className="mb-2 flex items-center gap-2 text-[15px] font-semibold">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent-soft text-[12px] font-bold text-accent">
          {step}
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function CopyBox({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="mt-2 flex items-stretch gap-1.5">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-lg border border-line bg-canvas px-2.5 py-2 font-mono text-[12px]">
        {value}
      </code>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          } catch {
            setCopied(false);
          }
        }}
        className="shrink-0 rounded-lg border border-line px-2.5 text-[12px] font-medium text-ink-soft transition-colors hover:bg-canvas"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
