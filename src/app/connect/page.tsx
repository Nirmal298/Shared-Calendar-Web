import Link from "next/link";
import { redirect } from "next/navigation";
import { ConnectPanel } from "@/components/ConnectPanel";
import { currentUser } from "@/lib/session";
import { users } from "@/lib/db";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

/**
 * Setup page for the MCP connector.
 *
 * This is the only place a user's MCP bearer key is ever issued, and it is
 * shown exactly once — the server stores only its SHA-256 hash.
 */
export default async function ConnectPage() {
  const session = await currentUser();
  if (!session) redirect("/");

  const col = await users();
  const record = await col.findOne({ email: session.email });
  const base = env().APP_BASE_URL.replace(/\/$/, "");

  return (
    <main className="mx-auto min-h-dvh w-full max-w-3xl p-5 sm:p-8">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-soft hover:text-ink"
      >
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden>
          <path d="M12 4l-6 6 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Back to calendar
      </Link>

      <h1 className="mt-4 text-2xl font-semibold">Connect Claude to your calendar</h1>
      <p className="mt-2 max-w-prose text-[14px] leading-relaxed text-ink-soft">
        Add this calendar to Claude as a custom connector, then schedule by
        voice or text from the Claude chat window. Claude will act as{" "}
        <strong className="font-semibold text-ink">{session.email}</strong>, so
        anything it books is attributed to you and checked against everyone
        else&apos;s bookings.
      </p>

      <ConnectPanel
        email={session.email}
        endpoint={`${base}/api/mcp`}
        pathEndpointBase={`${base}/api/mcp/k`}
        hasKey={Boolean(record?.apiKeyHash)}
        keyCreatedAt={record?.apiKeyCreatedAt?.toISOString() ?? null}
        keyLastUsedAt={record?.apiKeyLastUsedAt?.toISOString() ?? null}
      />
    </main>
  );
}
