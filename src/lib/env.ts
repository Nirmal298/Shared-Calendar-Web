/**
 * Environment configuration.
 *
 * Every secret is read from the environment — nothing is hardcoded and nothing
 * secret is ever committed. Values are validated once, lazily, so that a
 * missing variable fails with an actionable message instead of a confusing
 * runtime error deep inside the Google client.
 */
import { z } from "zod";

const schema = z.object({
  GOOGLE_CLIENT_ID: z.string().min(1, "Google OAuth client id is required"),
  GOOGLE_CLIENT_SECRET: z.string().min(1, "Google OAuth client secret is required"),

  /** The shared calendar every user reads from and writes to. */
  SHARED_CALENDAR_ID: z.string().min(1, "Shared calendar id is required"),

  MONGODB_URI: z.string().min(1, "MongoDB connection string is required"),
  MONGODB_DB: z.string().default("shared_calendar"),

  /** HS256 key for the session cookie. Generate with `openssl rand -base64 48`. */
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),

  /** Base64 32-byte key for AES-256-GCM at-rest encryption of refresh tokens. */
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .min(32, "TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key"),

  /** Public origin, e.g. https://your-app.vercel.app. No trailing slash. */
  APP_BASE_URL: z.string().url("APP_BASE_URL must be an absolute URL"),

  WORKDAY_START: z.string().regex(/^\d{1,2}:\d{2}$/).default("09:00"),
  WORKDAY_END: z.string().regex(/^\d{1,2}:\d{2}$/).default("18:00"),
  WORKDAY_DAYS: z.string().default("1,2,3,4,5,6,7"),
  DEFAULT_TIMEZONE: z.string().default("Asia/Kolkata"),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;

  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(
      `Invalid or missing environment configuration:\n${issues}\n\n` +
        `Copy .env.example to .env.local and fill in the values.`,
    );
  }

  cached = parsed.data;
  return cached;
}

/** The OAuth redirect URI, always derived from APP_BASE_URL so the two agree. */
export function redirectUri(): string {
  return `${env().APP_BASE_URL.replace(/\/$/, "")}/api/auth/callback`;
}

export function workingHoursFromEnv() {
  const e = env();
  return {
    start: e.WORKDAY_START,
    end: e.WORKDAY_END,
    days: e.WORKDAY_DAYS.split(",")
      .map((d) => Number(d.trim()))
      .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7),
  };
}
