"use client";

/** Typed fetch helpers for the browser. Thin on purpose — no state library. */

export interface PublicEventDto {
  id: string;
  title: string;
  description?: string;
  startIso: string;
  endIso: string;
  startUtc: number;
  endUtc: number;
  timeZone: string;
  allDay: boolean;
  ownerEmail: string;
  ownerName?: string;
  ownerColor: string;
  isMine: boolean;
  htmlLink?: string;
  updatedAt?: string;
}

export interface SuggestionDto {
  startIso: string;
  endIso: string;
  startUtc: number;
  endUtc: number;
  label: string;
  timeZone: string;
  onLaterDay: boolean;
}

export interface ConflictDto {
  message: string;
  blockedBy: { email: string; name?: string }[];
  conflicts: {
    eventId: string;
    title: string;
    ownerEmail: string;
    ownerName?: string;
    startUtc: number;
    endUtc: number;
    overlapMinutes: number;
    crossUser: boolean;
  }[];
}

export interface MeDto {
  signedIn: boolean;
  user?: {
    email: string;
    name?: string;
    picture?: string;
    timeZone: string;
    color: string;
  };
  google?: { connected: boolean; calendarId: string };
  mcp?: {
    hasKey: boolean;
    keyCreatedAt: string | null;
    keyLastUsedAt: string | null;
    endpoint: string;
  };
  workingHours?: { start: string; end: string };
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly conflict?: ConflictDto,
    readonly suggestions?: SuggestionDto[],
    readonly needsReauth?: boolean,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
    cache: "no-store",
  });

  const text = await response.text();
  const body = text ? JSON.parse(text) : {};

  if (!response.ok) {
    throw new ApiError(
      body?.error?.message ?? `Request failed (${response.status}).`,
      response.status,
      body?.error?.code,
      body?.conflict,
      body?.suggestions,
      body?.error?.needsReauth,
    );
  }
  return body as T;
}

export const api = {
  me: () => request<MeDto>("/api/me"),

  listEvents: (timeMin: string, timeMax: string, timeZone: string) =>
    request<{
      events: PublicEventDto[];
      timeZone: string;
      fetchedAt: number;
    }>(
      `/api/events?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(
        timeMax,
      )}&timeZone=${encodeURIComponent(timeZone)}`,
    ),

  checkAvailability: (payload: {
    startIso: string;
    endIso: string;
    timeZone: string;
    ignoreEventId?: string;
  }) =>
    request<{
      available: boolean;
      message: string;
      conflict: ConflictDto | null;
      suggestions: SuggestionDto[];
    }>("/api/availability", { method: "POST", body: JSON.stringify(payload) }),

  createEvent: (payload: {
    title: string;
    startIso: string;
    endIso: string;
    timeZone: string;
    description?: string;
    force?: boolean;
  }) =>
    request<{ event: PublicEventDto }>("/api/events", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateEvent: (
    id: string,
    payload: {
      title?: string;
      startIso?: string;
      endIso?: string;
      timeZone?: string;
      description?: string;
      force?: boolean;
    },
  ) =>
    request<{ event: PublicEventDto }>(`/api/events/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteEvent: (id: string) =>
    request<{ deleted: boolean }>(`/api/events/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  mintKey: () =>
    request<{ apiKey: string; endpoint: string; note: string }>("/api/me/key", {
      method: "POST",
    }),

  revokeKey: () => request<{ revoked: boolean }>("/api/me/key", { method: "DELETE" }),

  signOut: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
};
