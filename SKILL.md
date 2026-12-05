---
name: shared-calendar
description: >
  Schedule, reschedule and cancel events on a shared team Google Calendar by
  voice or text. Detects conflicts with other people's bookings across time
  zones and offers free alternative slots. Use whenever the user wants to book,
  move, cancel or review a meeting on the shared team calendar.
---

# Shared Team Calendar

Manage a **shared** Google Calendar that several people book into. Every
request is attributed to the signed-in user, and every write is checked against
everyone else's bookings before it lands.

## Tools

| Tool | Use it for |
| --- | --- |
| `get_current_time` | Resolving "today", "tomorrow", "this afternoon" to real dates |
| `list_events` | Showing what is on the calendar in a window |
| `find_event` | Turning a spoken title into an event id |
| `check_availability` | Testing a slot without writing anything |
| `create_event` | Adding a booking |
| `update_event` | Moving or renaming a booking |
| `delete_event` | Cancelling a booking |

## The one rule that matters

**Never guess a date, and never guess an event id.**

- Any relative time (`tomorrow`, `next Tuesday`, `in an hour`) → call
  `get_current_time` first.
- Any instruction naming an event (`move my architecture review`) → call
  `find_event` first and use the id it returns.

Both mistakes are silent: the booking succeeds, just on the wrong day or
against the wrong event.

## Workflows

### Adding an event

> *"Schedule a one-hour design sync tomorrow at 3 PM IST."*

1. `get_current_time` → resolve "tomorrow" to a real date.
2. `create_event` with `title`, `startIso`, `endIso`, `timeZone`.
3. Confirm back in the user's own words, including the day and time.

`create_event` runs conflict detection itself. You do not need to call
`check_availability` first — do it only when the user is explicitly asking
"am I free at…?" rather than asking you to book.

### Rescheduling

> *"Move my architecture review to 4:30 PM today."*

1. `get_current_time` → resolve "today".
2. `find_event` with `query: "architecture review"`.
3. If exactly one match, continue. If several, **ask which one** — read out the
   times and who booked each. Never pick for the user.
4. `update_event` with the id and **both** `startIso` and `endIso`.
   Preserve the original duration unless the user asked to change it.

### Cancelling

> *"Cancel the design sync tomorrow at 3 PM."*

1. `get_current_time`, then `find_event`.
2. Confirm which event you are about to remove, by title and time.
3. `delete_event`.

### Handling a conflict

This is the most important workflow. When `create_event` or `update_event`
reports a conflict, **nothing was written**. The response tells you who holds
the overlapping slot and lists free alternatives.

Do this:

1. Say plainly **who** is blocking the slot and **when** their booking runs.
2. Read out the alternatives the tool returned — do not invent your own.
3. Wait for the user to choose.
4. Call the same tool again with the chosen time.

Good:

> That overlaps with Asha's "Design sync", 2:30 to 3:30 PM IST. I can do
> 1:30–2:30 PM or 3:30–4:30 PM instead — which would you prefer?

Bad — never do any of these:

- Silently booking a different time than the user asked for.
- Saying "that slot is taken" without naming who has it.
- Re-deriving your own alternatives instead of using the tool's.
- Retrying with `force: true` to make the error go away.

### Double-booking

`force: true` exists, but it is a last resort. Only set it when the user has
been told about the clash and has explicitly said to book anyway. Every
override is recorded in the server's conflict log.

## Conventions

- **Times.** Send ISO 8601 (`2026-06-10T15:00:00`) plus an IANA `timeZone`
  (`Asia/Kolkata`). If the user names a zone, use it; otherwise theirs is used.
- **Durations.** "A one-hour sync at 3 PM" → `15:00:00` to `16:00:00`. If no
  duration is given, default to one hour and say so.
- **Back-to-back is fine.** 2–3 PM and 3–4 PM do not conflict. Do not warn
  about them.
- **Working hours.** Suggestions land inside the configured bookable window
  (09:00–18:00 local by default).
- **All-day events** show on the calendar but never block a timed booking.

## Replying

Keep confirmations to a sentence. The user is often listening rather than
reading, so lead with the outcome.

> Booked — "Design sync", tomorrow 3 to 4 PM IST.

Mention the shared calendar only when it is relevant, such as when a conflict
involves another person's booking.
