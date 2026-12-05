# Shared Team Calendar — conflict-aware scheduling with an MCP server

A multi-user shared Google Calendar with timezone-aware conflict detection,
smart alternative-slot resolution, and a remote MCP server that lets each user
schedule by voice from inside Claude.

Three surfaces, one backend, one set of rules:

| Surface | What it does |
| --- | --- |
| **Backend API** | CRUD against the shared Google Calendar, conflict engine, MongoDB metadata + audit log |
| **Web app (Vercel)** | Visual day/week calendar, manual add/edit/delete, live conflict warnings. **No AI chat of any kind.** |
| **MCP server** | `/api/mcp` Streamable HTTP endpoint so Claude can add, move and cancel events by voice |

> The custom frontend contains **no chatbot, chat widget, assistant sidebar or
> natural-language input**. All conversational scheduling happens inside Claude
> through the MCP server. This is enforced by design — there is no LLM client
> code in the frontend bundle at all.

---

## Architecture

```
                         ┌──────────────────────────────┐
  claude.ai / Desktop ──▶ │  POST /api/mcp               │
      (voice or text)     │  Streamable HTTP · JSON-RPC  │
                          │  Bearer: user-scoped key     │
                          └──────────────┬───────────────┘
                                         │
  Browser ──▶ /api/events, /api/availability ──┐
   (Google Sign-In, session cookie)            │
                                               ▼
                               ┌───────────────────────────────┐
                               │   src/lib/calendar-service    │
                               │   one orchestration layer     │
                               └───┬───────────────┬───────────┘
                                   │               │
                   ┌───────────────▼──┐      ┌─────▼──────────────┐
                   │ conflict engine  │      │ Google Calendar API│
                   │ + slot resolver  │      │ (acting as the     │
                   │ (pure, tested)   │      │  requesting user)  │
                   └──────────────────┘      └────────────────────┘
                                   │
                           ┌───────▼────────┐
                           │ MongoDB Atlas  │
                           │ owners · audit │
                           └────────────────┘
```

**Both surfaces call the same `calendar-service` functions.** The conflict
rules cannot drift between "what the website does" and "what the AI does",
because there is only one implementation.

### Why these choices

- **Google Calendar is the source of truth for times.** MongoDB stores what
  Google will not keep for us: application-level ownership, the change source
  (`web` / `mcp`), and an audit trail of every conflict rejected or overridden.
- **Each user acts with their own OAuth grant.** Google then records them as the
  event creator, so attribution is real at the calendar level — not just a label
  in our database. No account, password or token is shared between users.
- **Everything is normalised to absolute UTC instants at the boundary.** All
  comparison happens on epoch milliseconds; zones are re-applied only for
  display. This removes a whole class of timezone bugs by construction.

---

## Conflict rules

| Case | Result |
| --- | --- |
| `14:00–15:00` vs `15:00–16:00` | **No conflict** — half-open intervals, boundaries touch only |
| `14:00–15:00` vs `14:30–15:30` | Conflict, 30 min overlap |
| `14:00 IST` vs `08:30 UTC` | **Conflict** — same absolute instant |
| `14:00 IST` vs `14:00 UTC` | No conflict — 5½ hours apart |
| Editing an event onto its own time | No conflict — the event is excluded from its own scan |
| All-day entries, or events marked *Free* in Google | Shown, never block a booking |

Overlap test: `a.start < b.end && b.start < a.end`.

When a conflict is found the API **rejects the write** and returns who holds the
slot plus at least two free alternatives, ranked by how close they are to what
the user originally asked for. Suggestions stay inside working hours
(09:00–18:00 local by default, configurable) and roll forward to later days
only when the requested day genuinely cannot fit the meeting.

---

## Setup

### Prerequisites

Node.js 20+, a Google account, a free MongoDB Atlas cluster, a Vercel account.

### 1 — Google Cloud

1. Create a project at [console.cloud.google.com](https://console.cloud.google.com).
   No billing account is required.
2. **APIs & Services → Library** → enable **Google Calendar API**.
3. **OAuth consent screen** → External. Add scopes:
   - `.../auth/userinfo.email`
   - `.../auth/userinfo.profile`
   - `.../auth/calendar.events`
   - `.../auth/calendar.readonly`
4. Add **both** Google accounts (User A and User B) as **Test users**.
5. **Credentials → Create credentials → OAuth client ID → Web application.**
   Authorised redirect URIs:
   ```
   http://localhost:3000/api/auth/callback
   https://<your-app>.vercel.app/api/auth/callback
   ```
   Keep the client ID and secret.

### 2 — The shared calendar

1. As **User A**, open [calendar.google.com](https://calendar.google.com) and
   create a new calendar, e.g. *Team Calendar*.
2. **Settings → Share with specific people** → add **User B** with
   **“Make changes to events”**.
3. **Settings → Integrate calendar → Calendar ID** — copy it. It looks like
   `abc123@group.calendar.google.com`.

### 3 — MongoDB Atlas

Create a free **M0** cluster, add a database user, and under **Network Access**
allow `0.0.0.0/0` so Vercel's serverless functions can connect. Copy the
connection string.

### 4 — Configure and run

```bash
npm install
cp .env.example .env.local
```

Fill in `.env.local`. Generate the two secrets with:

```bash
openssl rand -base64 48   # SESSION_SECRET
openssl rand -base64 32   # TOKEN_ENCRYPTION_KEY  (must decode to 32 bytes)
```

Then:

```bash
npm run dev          # http://localhost:3000
npm test             # 69 unit tests
npm run typecheck
```

### 5 — Deploy to Vercel

```bash
npx vercel --prod
```

Add every variable from `.env.example` in **Project → Settings → Environment
Variables**, setting `APP_BASE_URL` to your real deployment URL (no trailing
slash). Then add that origin's callback to the Google OAuth client's authorised
redirect URIs.

Both frontend and backend deploy as one Vercel project, so there is one HTTPS
origin, no CORS between them, and no cold-start hop between services.

---

## Connecting Claude

1. Sign in to the deployed web app with Google.
2. Open **Connect Claude** and press **Generate key**. Copy it — it is shown
   once and only its SHA-256 hash is stored.
3. In **claude.ai → Settings → Connectors → Add custom connector** (or the same
   screen in Claude Desktop):
   - URL: `https://<your-app>.vercel.app/api/mcp`
   - Header: `Authorization: Bearer mcp_...`
4. Enable the connector in a new chat and dictate:

   > *"Schedule a one-hour design sync tomorrow at 3 PM IST."*
   > *"Move my architecture review to 4:30 PM today."*
   > *"Cancel the design sync tomorrow at 3 PM."*

**Each user generates their own key from their own sign-in**, which is what
makes cross-user conflict detection work: Claude acts as that specific person.

### Claude Desktop over stdio

If you prefer a local stdio server, [`mcp-stdio/server.mjs`](mcp-stdio/server.mjs)
is a dependency-free bridge to the same endpoint. Copy
[`mcp-stdio/claude_desktop_config.example.json`](mcp-stdio/claude_desktop_config.example.json)
into your `claude_desktop_config.json` and set the two env vars.

### If your client cannot set a custom header

Use `https://<your-app>.vercel.app/api/mcp/k/<your-key>`. Same credential, same
revocation — but prefer the header form, since URLs land in logs more readily.

---

## MCP tools

| Tool | Purpose |
| --- | --- |
| `get_current_time` | Resolve "today"/"tomorrow" against the real clock |
| `list_events` | What is on the shared calendar, and who booked it |
| `find_event` | Turn a spoken title into an event id |
| `check_availability` | Test a slot without writing |
| `create_event` | Add — conflict-checked |
| `update_event` | Move or rename — conflict-checked |
| `delete_event` | Cancel |

The agent-facing workflow rules live in [`SKILL.md`](SKILL.md), also packaged at
`.agents/skills/shared-calendar/SKILL.md`.

---

## API

All routes accept **either** a browser session cookie **or**
`Authorization: Bearer <key>`.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/events?timeMin&timeMax&timeZone` | List events in a window |
| `POST` | `/api/events` | Create — `409` with suggestions on conflict |
| `PATCH` | `/api/events/{id}` | Edit — `409` with suggestions on conflict |
| `DELETE` | `/api/events/{id}` | Delete |
| `POST` | `/api/availability` | Read-only conflict pre-flight |
| `GET` | `/api/me` | Session + connector state |
| `POST` / `DELETE` | `/api/me/key` | Mint / revoke an MCP key |
| `POST` | `/api/mcp` | MCP Streamable HTTP endpoint |

A conflict response:

```json
{
  "error": { "code": "slot_conflict", "message": "That time overlaps with Asha's booking \"Design sync\" (2:30 PM – 3:30 PM IST on Wed, 10 Jun 2026). The nearest free slots are: (1) 1:30 PM – 2:30 PM IST…" },
  "conflict": {
    "blockedBy": [{ "email": "asha@example.com", "name": "Asha" }],
    "conflicts": [{ "eventId": "…", "ownerEmail": "asha@example.com", "overlapMinutes": 30, "crossUser": true }]
  },
  "suggestions": [
    { "startIso": "2026-06-10T13:30:00+05:30", "endIso": "2026-06-10T14:30:00+05:30", "label": "1:30 PM – 2:30 PM IST on Wed, 10 Jun 2026", "onLaterDay": false }
  ]
}
```

---

## Security

- **No secrets in the repository.** Everything is environment-configured;
  `.env*` is gitignored and only `.env.example` is committed.
- **Google refresh tokens are encrypted at rest** with AES-256-GCM before they
  reach MongoDB, so a database leak is not an account compromise.
- **MCP keys are stored as SHA-256 hashes only**, compared in constant time, and
  revocable from the Connect page.
- **Session cookies are HTTP-only, `SameSite=Lax`, signed (HS256)** and carry
  identity only — never a Google token.
- **OAuth is CSRF-protected** by a nonce mirrored into a short-lived cookie.
- **No shared passwords.** Multi-user access comes from Google's own calendar
  sharing plus per-user OAuth grants.

---

## Testing

```bash
npm test              # 69 tests
npm run test:coverage
```

Covers back-to-back boundaries, cross-timezone collisions, DST spring-forward
and fall-back days, slot ranking, working-hours bounds, weekend skipping, and
the MCP tool contract. See [`AI_REPORT.md`](AI_REPORT.md) for results and for
the bugs these tests caught.

---

## Project layout

```
src/
  lib/
    time.ts              # timezone primitives — UTC normalisation, DST-safe
    conflict.ts          # overlap detection, attribution  (pure)
    slots.ts             # free-gap search, ranked suggestions  (pure)
    calendar-service.ts  # orchestration: Google + Mongo + engine
    google.ts            # OAuth, token refresh, error mapping
    db.ts models.ts      # MongoDB Atlas, documents, indexes
    crypto.ts            # AES-256-GCM, API key hashing
    session.ts actor.ts  # cookie session, dual-surface auth
    mcp/
      protocol.ts        # JSON-RPC + Streamable HTTP envelope
      tools.ts           # the 7 tool definitions
      handler.ts         # dispatch, auth, negotiation
  app/
    page.tsx             # calendar  (no chatbot)
    connect/page.tsx     # MCP key issuance
    api/…
  components/            # WeekGrid, EventModal, CalendarApp, ConnectPanel
tests/                   # 69 unit tests
mcp-stdio/               # Claude Desktop bridge
.agents/skills/shared-calendar/SKILL.md
```
