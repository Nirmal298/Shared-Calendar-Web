#!/usr/bin/env node
/**
 * Setup verification.
 *
 * Checks every external dependency the app needs BEFORE you start the server,
 * so a misconfiguration surfaces here with a specific remedy rather than as an
 * opaque 500 during a demo.
 *
 *   node scripts/verify-setup.mjs
 *
 * Prints no secret values — only whether each one is present and well-formed.
 */
import { MongoClient } from "mongodb";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const ENV_FILE = process.argv[2] ?? ".env.local";
const pass = (m) => console.log(`  \x1b[32mPASS\x1b[0m  ${m}`);
const fail = (m, hint) => { console.log(`  \x1b[31mFAIL\x1b[0m  ${m}`); if (hint) console.log(`        -> ${hint}`); failures++; };
const warn = (m) => console.log(`  \x1b[33mWARN\x1b[0m  ${m}`);
let failures = 0;

if (!existsSync(ENV_FILE)) {
  console.error(`${ENV_FILE} not found. Copy .env.example to .env.local first.`);
  process.exit(1);
}

const env = Object.fromEntries(
  readFileSync(ENV_FILE, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.trimStart().startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }),
);

console.log("\n\x1b[1mEnvironment\x1b[0m");
console.log(`        reading ${resolve(ENV_FILE)}`);

// Structural check. A duplicated key silently overrides the one above it, which
// is the commonest reason an edit looks like it "did not take".
{
  const counts = {};
  for (const line of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const k = t.slice(0, t.indexOf("=")).trim();
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const dupes = Object.entries(counts).filter(([, n]) => n > 1);
  if (dupes.length) {
    fail(
      `duplicate keys: ${dupes.map(([k, n]) => `${k} x${n}`).join(", ")}`,
      "the LAST occurrence wins - delete the earlier placeholder line",
    );
  } else {
    pass("no duplicate keys");
  }
}

const clientId = env.GOOGLE_CLIENT_ID ?? "";
clientId.endsWith(".apps.googleusercontent.com")
  ? pass("GOOGLE_CLIENT_ID")
  : fail("GOOGLE_CLIENT_ID", "must end in .apps.googleusercontent.com");

const secret = env.GOOGLE_CLIENT_SECRET ?? "";
secret.length > 10 && !secret.includes("placeholder")
  ? pass("GOOGLE_CLIENT_SECRET")
  : fail("GOOGLE_CLIENT_SECRET", "copy it from the OAuth client in Google Auth Platform -> Clients");

const cal = env.SHARED_CALENDAR_ID ?? "";
if (cal.endsWith("@group.calendar.google.com")) pass("SHARED_CALENDAR_ID (shared calendar)");
else if (cal.startsWith("http")) fail("SHARED_CALENDAR_ID", "that is the Public URL; use the 'Calendar ID' field above it");
else if (cal.endsWith("@gmail.com")) fail("SHARED_CALENDAR_ID", "that is your personal calendar; create a separate one and use its ID");
else fail("SHARED_CALENDAR_ID", "expected something ending in @group.calendar.google.com");

const sess = env.SESSION_SECRET ?? "";
sess.length >= 32 ? pass("SESSION_SECRET") : fail("SESSION_SECRET", "openssl rand -base64 48");

let keyOk = false;
try { keyOk = Buffer.from(env.TOKEN_ENCRYPTION_KEY ?? "", "base64").length === 32; } catch { /* ignore */ }
keyOk ? pass("TOKEN_ENCRYPTION_KEY") : fail("TOKEN_ENCRYPTION_KEY", "must decode to exactly 32 bytes: openssl rand -base64 32");

const base = env.APP_BASE_URL ?? "";
if (!/^https?:\/\//.test(base)) fail("APP_BASE_URL", "must be an absolute URL");
else if (base.endsWith("/")) fail("APP_BASE_URL", "remove the trailing slash");
else pass(`APP_BASE_URL (${base})`);
if (base.startsWith("http://") && !base.includes("localhost")) warn("APP_BASE_URL is http:// on a non-local host");

console.log(`\n  Redirect URI that must exist in your Google OAuth client:\n    ${base}/api/auth/callback`);

console.log("\n\x1b[1mMongoDB Atlas\x1b[0m");
const uri = env.MONGODB_URI ?? "";

// Show the non-secret shape of what was actually parsed: scheme, user and host.
// Without this, "still the example value" is impossible to argue with.
{
  const host = (uri.match(/@([^/?]+)/) || [])[1] ?? "(no host found)";
  const user = (uri.match(/\/\/([^:]+):/) || [])[1] ?? "(no user found)";
  const scheme = uri.split("://")[0] || "(none)";
  console.log(`        parsed  scheme=${scheme}  user=${user}  host=${host}  len=${uri.length}`);
}

if (!uri.startsWith("mongodb")) {
  fail("MONGODB_URI", "paste the connection string from Atlas -> Connect -> Drivers");
} else if (uri.includes("<")) {
  fail("MONGODB_URI", "the <db_password> placeholder is still there - replace it, angle brackets included");
} else if (uri.includes("cluster.example")) {
  fail("MONGODB_URI", "still the example value from .env.example");
} else {
  pass(`MONGODB_URI (${(uri.match(/@([^/?]+)/) || [])[1] ?? "?"})`);

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000 });
  const started = Date.now();
  try {
    await client.connect();
    const db = client.db(env.MONGODB_DB || "shared_calendar");
    await db.command({ ping: 1 });
    pass(`connected in ${Date.now() - started}ms`);

    await Promise.all([
      db.collection("users").createIndex({ email: 1 }, { unique: true }),
      db.collection("users").createIndex({ apiKeyHash: 1 }, { sparse: true }),
      db.collection("event_meta").createIndex({ googleEventId: 1 }, { unique: true }),
      db.collection("event_meta").createIndex({ startUtc: 1, endUtc: 1 }),
      db.collection("event_meta").createIndex({ ownerEmail: 1 }),
      db.collection("conflict_logs").createIndex({ createdAt: -1 }),
      db.collection("conflict_logs").createIndex({ createdAt: 1 }, { expireAfterSeconds: 2_592_000 }),
    ]);
    pass("indexes created (write access confirmed)");

    for (const name of ["users", "event_meta", "conflict_logs"]) {
      console.log(`        ${name.padEnd(15)} ${await db.collection(name).countDocuments()} docs`);
    }
  } catch (err) {
    const msg = err?.message ?? String(err);
    if (/Authentication failed|bad auth/i.test(msg)) fail("connection", "wrong database username or password in the URI");
    else if (/ETIMEDOUT|ENOTFOUND|querySrv|whitelist|not allowed/i.test(msg)) fail("connection", "Atlas Network Access is probably missing 0.0.0.0/0");
    else fail(`connection: ${msg}`);
  } finally {
    await client.close().catch(() => {});
  }
}

console.log(
  failures === 0
    ? "\n\x1b[32m\x1b[1mAll checks passed.\x1b[0m Run `npm run dev` and sign in.\n"
    : `\n\x1b[31m\x1b[1m${failures} check(s) failed.\x1b[0m Fix the items above, then re-run.\n`,
);
process.exit(failures === 0 ? 0 : 1);
