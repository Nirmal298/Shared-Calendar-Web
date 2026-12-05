# AI Code Evaluation & Testing Report

**Project:** Shared Team Calendar — conflict-aware scheduling with an MCP server
**Date:** 5 December 2026

---

## 1. Which AI coding assistants were used, and how

### Claude Code (Opus) — primary, effectively the whole build

Used as a pair programmer driving the terminal directly: scaffolding, writing
every module, running `tsc`, running the test suite, starting a local server and
probing the MCP endpoint with `curl`.

**How it was prompted.** The brief was given as the assessment PDF, with a
single instruction to analyse it and start building. Three decisions that
materially change the architecture were escalated back before any code was
written rather than guessed at:

1. **Backend stack** — the brief says "FastAPI strongly preferred", but Python
   was not installed on the machine (only the Windows Store stub) and the rubric
   itself reads "FastAPI/Node.js". Chose Node + TypeScript on Vercel so the
   frontend, backend and MCP server share one HTTPS origin and one deploy.
2. **Database** — MongoDB Atlas over Firestore, for a single connection string
   and no GCP billing linkage.
3. **MCP host** — a remote Streamable HTTP endpoint for claude.ai Custom
   Connectors, which also serves Claude Desktop through a thin stdio bridge.

Prompting that worked well:

- **Decide, then build.** Asking for the three decisions up front avoided a
  mid-build rewrite.
- **Pure core first.** The conflict engine and time primitives were written and
  fully unit-tested *before* anything touched Google or Mongo. Those tests
  caught two real bugs (§2).
- **Name the edge case in the prompt.** "Back-to-back must not conflict",
  "IST vs UTC", "DST" were stated explicitly. Every one became a test.
- **Verify with the real thing.** Rather than trusting that the MCP route was
  spec-compliant, the server was started and probed with nine `curl` cases
  including malformed JSON and missing auth.

What needed correcting mid-flight is in §2 and §3 — the model's first attempt
was wrong or clumsy more than once.

### No other assistant was used

No Cursor, Copilot or Antigravity. Every line in this repository was produced in
one Claude Code session and then reviewed, tested, or rewritten as described
below.

---

## 2. Bugs in AI-generated code, and how they were fixed

### 2.1 DST arithmetic bug in working-hours resolution — **caught by a test**

The most serious bug found, and in the exact function written to *prevent*
timezone bugs.

`wallClockOnDay()` converts a working-hours bound like `"09:00"` into an absolute
instant for a given day. The first implementation:

```ts
// WRONG
const day = DateTime.fromMillis(anchorUtc, { zone: "utc" }).setZone(zone).startOf("day");
return day.plus({ hours: hour, minutes: minute }).toUTC().toMillis();
```

`plus()` adds a **duration**. On a US spring-forward day (2026-03-08, when 02:00
jumps to 03:00) adding nine hours to local midnight lands on **10:00, not
09:00** — one of those nine hours does not exist. Every suggested slot on a DST
transition day would have been an hour late.

Worse, the original code carried a comment asserting the opposite:
`// plus() rather than set() so that 24:00 and DST transitions resolve sanely.`
A confidently wrong comment is harder to catch in review than no comment.

**Caught by:** `tests/time.test.ts` →
*"keeps 09:00 local meaning 09:00 local on both sides of a transition"*.

**Fix** — calendar arithmetic, not duration arithmetic:

```ts
if (hour === 24) return day.plus({ days: 1 }).toUTC().toMillis();
return day.set({ hour, minute }).toUTC().toMillis();
```

`set()` is DST-aware: `09:00` means `09:00` local on all 365 days. The `24:00`
case still uses `plus({ days: 1 })`, which is correct because it genuinely means
"the start of the next day". Three regression tests now pin this: a 23-hour day,
a 25-hour day, and a stable 24-hour day in IST (India observes no DST).

### 2.2 `update_event` omitted the `force` warning — **caught by a contract test**

`create_event`'s description told the model never to set `force: true` without
explicit user consent. `update_event`'s description — written minutes later —
silently omitted it, even though it accepts the same parameter.

This is the kind of gap that never shows up in a typecheck or a happy-path demo,
but would eventually let an agent quietly overwrite someone else's meeting.

**Caught by:** `tests/mcp-protocol.test.ts` →
*"warns the model about force in both mutating tools"* — a test asserting that
every mutating tool's description mentions `force`.

**Fix:** added the same two-sentence guidance to `update_event`. The test now
guards the invariant for any tool added later.

### 2.3 Infrastructure failures reported as authentication failures — **caught by a live probe**

The MCP handler's auth block read:

```ts
// WRONG
const message = err instanceof UnauthorizedError ? err.message : "Authentication failed.";
```

Probing the running server with a bogus key returned *"Authentication failed."* —
but the real cause was that MongoDB was unreachable (the smoke test ran with
placeholder credentials). Any database outage or config error would have told
the operator their **key** was bad, sending them to debug entirely the wrong
component.

**Fix:** separate the two. A genuine `UnauthorizedError` returns its specific
message; anything else is logged server-side and reported as *"a backend service
is unavailable… this is a server-side problem, not a bad key."*

### 2.4 Classic AI calendar bugs that were pre-empted

These are mistakes LLM-generated calendar code makes by default. Each was
designed out, and each is pinned by a test or an explicit comment:

| Failure mode | What was done instead |
| --- | --- |
| Comparing wall-clock strings, so `14:00 IST` and `14:00 UTC` look equal | Everything normalises to epoch-ms UTC at the boundary. Two tests assert these do *not* collide, and that `14:00 IST` *does* collide with `08:30 UTC`. |
| Treating back-to-back bookings as a conflict | Half-open intervals: `a.start < b.end && b.start < a.end`. First test in the suite. |
| An edit conflicting with the event's own stored copy | `candidate.id` is excluded from the scan. Regression test present. |
| Refresh token missing days later | `access_type: "offline"` **and** `prompt: "consent"`. Without the second, Google returns a refresh token only on a user's first-ever authorisation and silently none afterwards — so background MCP calls break later, not immediately. |
| Recurring events conflicting only on their first occurrence | `singleEvents: true` expands a weekly standup into real instances. |
| Exhausting Atlas connections from serverless | The Mongo client promise is cached on `globalThis`, not reconnected per invocation. |
| Re-interpreting an offset-bearing timestamp in the server's zone | `parseToUtcMillis` detects an explicit offset or `Z` and lets it win over the fallback zone. Test asserts `…T14:00:00+05:30` parsed with a UTC fallback still means 14:00 IST. |

### 2.5 Clumsy code the model wrote and then replaced

- **A hand-rolled `useForceUpdate` hook.** The first version of the current-time
  indicator in `WeekGrid.tsx` used a `useRef` + a `useState` shim + an import
  statement at the bottom of the file. It typechecked and worked, and it was
  unreadable. Replaced with a plain `useState<number | null>`.
- **`mcp-handler` as a dependency.** Its peer set pulls `@vercel/otel`,
  `@opentelemetry/api` and `@modelcontextprotocol/server` for what is, in a
  stateless server, a few hundred lines of JSON-RPC. Dropped in favour of a
  direct implementation — fewer moving parts, and the protocol handling is
  readable rather than hidden behind an adapter.

---

## 3. An honest note on test coverage

`vitest --coverage` reports `src/lib/slots.ts` and `src/lib/time.ts` but **does
not list `src/lib/conflict.ts`**, despite that module being imported by
`tests/conflict.test.ts` and exercised by 17 passing tests.

This was investigated rather than ignored: the filename was byte-checked, the
glob was broadened to `**/conflict.ts`, and the provider was swapped from `v8`
to `istanbul`. None of it made the file appear. The cause is still unidentified;
it is a reporting artefact, not a gap in the tests.

Rather than quote a coverage figure for a file the tool will not measure, the
per-module test counts are given below. **The engine is well tested; the tool
will not confirm it, and inventing a percentage would be worse than saying so.**

---

## 4. Test results

```
$ npm test

 ✓ tests/conflict.test.ts       (17 tests)
 ✓ tests/slots.test.ts          (20 tests)
 ✓ tests/time.test.ts           (18 tests)
 ✓ tests/mcp-protocol.test.ts   (14 tests)

 Test Files  4 passed (4)
      Tests  69 passed (69)
   Duration  ~4.5s
```

```
$ npm run test:coverage

File       | % Stmts | % Branch | % Funcs | % Lines
-----------|---------|----------|---------|--------
slots.ts   |     100 |    94.44 |     100 |     100
time.ts    |   97.72 |    96.55 |    90.9 |   97.61
```

`$ npm run typecheck` — clean. `$ npm run build` — succeeds, all 13 routes
server-rendered on demand.

### Conflict detection — 17 tests

Back-to-back boundaries in both directions · partial overlap · full containment
· identical ranges · disjoint ranges · the brief's worked example (User B books
2:00–3:00 PM over User A's 2:30–3:30 PM) with owner attribution · same-user vs
cross-user flagging · self-exclusion when editing · multiple collisions ordered
by start time · owner de-duplication · IST/UTC collision of the same instant ·
wall-clock lookalikes that must *not* collide · explicit offset beating the
fallback zone · back-to-back across zones · busy-block merging and
non-mutation of inputs.

### Slot suggestion — 20 tests

Free-gap splitting, clipping and full-day exhaustion · working-window
resolution · **at least 2 alternatives as the brief requires** · duration
preserved on every suggestion · no suggestion ever overlaps an existing booking
· every suggestion inside 09:00–18:00 local · ranked closest-to-requested first
· ISO strings carry the right offset · granularity snapping · roll-forward when
the day is full · ignoring the event being rescheduled · never suggesting the
past · custom working windows · weekend skipping · requester's zone differing
from the busy events' zone · zero and impossible durations.

Every test pins `notBefore` to a fixed instant, so results never depend on the
wall clock the suite happens to run at.

### Time primitives — 18 tests

Zone-less vs offset-bearing vs `Z`-suffixed parsing · unparseable input and
unknown zones rejected · zero-length and reversed ranges rejected · duration
across a zone boundary · **DST: 23-hour spring-forward day, 25-hour fall-back
day, stable 24-hour IST day, and 09:00 staying 09:00 across a transition** ·
`HH:mm` resolution against the correct local day · `24:00` as end-of-day ·
malformed times rejected · human-readable formatting in multiple zones.

### MCP contract — 14 tests

JSON-RPC envelope shape · notification detection (missing *and* null id, with
`id: 0` correctly **not** a notification) · tool-result wrapping and `isError` ·
protocol version self-consistency · exactly the seven documented tools present ·
all three mandatory voice operations present · valid JSON Schema on every tool ·
every `required` field is a real property · descriptions substantial enough for
model selection · `force` warned about in both mutating tools · no duplicate
names.

### Live protocol verification

The built server was started and probed directly:

| Probe | Result |
| --- | --- |
| `initialize` | Negotiates `2025-06-18`, returns server info + instructions |
| `tools/list` | 7 tools, correct `required` arrays |
| `tools/call` with no auth | `isError` — no data leaked |
| `tools/call` with a bad key | `isError`, no stack trace exposed |
| `notifications/initialized` | `202 Accepted`, empty body |
| Unknown method | `-32601` |
| Malformed JSON | `-32700` |
| `GET /api/mcp` | `405` — no SSE offered |
| `OPTIONS /api/mcp` | `204` with CORS headers |

---

## 5. What is not covered

Stated plainly so a reviewer does not have to find it:

- **No integration tests against live Google Calendar or Atlas.** Those paths
  (`calendar-service.ts`, `google.ts`, `db.ts`) are verified manually and in the
  video demo, not automatically. Testing them properly needs either recorded
  HTTP fixtures or a dedicated test calendar; neither fits the 48-hour window.
- **No end-to-end browser tests.** The frontend is verified by hand.
- **Concurrency.** Two users booking the identical slot within the same few
  hundred milliseconds could both pass the pre-flight check. Google's own
  calendar is the final arbiter and will hold both events; resolving this
  properly needs a short-lived reservation lock in Mongo, which is noted here as
  a known limitation rather than silently left out.
- **The coverage reporting gap in §3.**
