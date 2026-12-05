/**
 * Database document shapes.
 *
 * Google Calendar remains the source of truth for event times — this database
 * holds the metadata Google will not keep for us: which application user owns a
 * booking, when we last touched it, and an audit trail of every conflict the
 * engine has rejected or flagged.
 */

export interface UserDoc {
  email: string;
  name?: string;
  picture?: string;

  /** AES-256-GCM ciphertext of the Google refresh token. Never plaintext. */
  refreshTokenEnc?: string;

  /** SHA-256 of the user's MCP bearer key. The key itself is never stored. */
  apiKeyHash?: string;
  apiKeyCreatedAt?: Date;
  apiKeyLastUsedAt?: Date;

  /** Preferred IANA zone, captured from the browser at sign-in. */
  timeZone?: string;

  /** Stable colour for this user's events in the UI. */
  colorIndex?: number;

  createdAt: Date;
  updatedAt: Date;
  lastLoginAt?: Date;
}

export interface EventMetaDoc {
  googleEventId: string;
  calendarId: string;

  /** Denormalised copy of the times, so conflict queries never need Google. */
  startUtc: number;
  endUtc: number;
  timeZone: string;
  title: string;

  /** Application-level ownership, independent of Google's organizer field. */
  ownerEmail: string;
  ownerName?: string;

  /** Which surface the change came from. Useful in the demo and for debugging. */
  source: "web" | "mcp" | "sync";

  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date;
}

export interface ConflictLogDoc {
  /** Who attempted the booking. */
  attemptedByEmail: string;
  attemptedTitle: string;
  attemptedStartUtc: number;
  attemptedEndUtc: number;
  attemptedTimeZone: string;

  /** The events that blocked it. */
  conflictsWith: {
    googleEventId: string;
    title: string;
    ownerEmail: string;
    startUtc: number;
    endUtc: number;
    overlapMinutes: number;
    crossUser: boolean;
  }[];

  /** Alternatives the engine offered at the time. */
  suggestedSlots: { startUtc: number; endUtc: number; label: string }[];

  source: "web" | "mcp";
  outcome: "rejected" | "forced";
  createdAt: Date;
}

/** Deterministic colour assignment so a user keeps the same badge colour. */
export const USER_COLORS = [
  "#2563eb", // blue
  "#16a34a", // green
  "#db2777", // pink
  "#ea580c", // orange
  "#7c3aed", // violet
  "#0891b2", // cyan
] as const;

export function colorForEmail(email: string): string {
  let hash = 0;
  for (let i = 0; i < email.length; i++) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  return USER_COLORS[hash % USER_COLORS.length];
}
