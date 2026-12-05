/**
 * MongoDB Atlas connection.
 *
 * Serverless functions are frozen and thawed rather than torn down, so the
 * client is cached on globalThis. Without this, every invocation opens a new
 * connection pool and Atlas's free-tier connection limit is exhausted within
 * minutes — a classic serverless-plus-Mongo failure.
 */
import { MongoClient, type Collection, type Db } from "mongodb";
import { env } from "./env";
import type { ConflictLogDoc, EventMetaDoc, UserDoc } from "./models";

declare global {
  // eslint-disable-next-line no-var
  var __mongoClientPromise: Promise<MongoClient> | undefined;
}

function clientPromise(): Promise<MongoClient> {
  if (!globalThis.__mongoClientPromise) {
    const client = new MongoClient(env().MONGODB_URI, {
      maxPoolSize: 10,
      // Fail fast rather than hanging a serverless request for 30s.
      serverSelectionTimeoutMS: 8_000,
      retryWrites: true,
    });
    globalThis.__mongoClientPromise = client.connect();
  }
  return globalThis.__mongoClientPromise;
}

export async function db(): Promise<Db> {
  const client = await clientPromise();
  return client.db(env().MONGODB_DB);
}

export async function users(): Promise<Collection<UserDoc>> {
  return (await db()).collection<UserDoc>("users");
}

export async function eventMeta(): Promise<Collection<EventMetaDoc>> {
  return (await db()).collection<EventMetaDoc>("event_meta");
}

export async function conflictLogs(): Promise<Collection<ConflictLogDoc>> {
  return (await db()).collection<ConflictLogDoc>("conflict_logs");
}

/**
 * Create indexes. Safe to call repeatedly; Mongo makes this a no-op once the
 * index exists. Invoked lazily on first write rather than at import time so a
 * cold start is not slowed down by index negotiation.
 */
let indexesReady: Promise<void> | null = null;

export function ensureIndexes(): Promise<void> {
  if (!indexesReady) {
    indexesReady = (async () => {
      const [u, m, c] = await Promise.all([users(), eventMeta(), conflictLogs()]);
      await Promise.all([
        u.createIndex({ email: 1 }, { unique: true }),
        u.createIndex({ apiKeyHash: 1 }, { sparse: true }),
        m.createIndex({ googleEventId: 1 }, { unique: true }),
        m.createIndex({ startUtc: 1, endUtc: 1 }),
        m.createIndex({ ownerEmail: 1 }),
        c.createIndex({ createdAt: -1 }),
        // Conflict logs are diagnostic; expire them after 30 days.
        c.createIndex({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 }),
      ]);
    })().catch((err) => {
      // Never let index creation take down a request; reset so it retries.
      indexesReady = null;
      throw err;
    });
  }
  return indexesReady;
}
