/**
 * At-rest encryption for Google refresh tokens and MCP API keys.
 *
 * A refresh token is a long-lived credential that can act on a user's calendar;
 * storing it as plaintext in the database would mean a database leak is a full
 * account compromise. AES-256-GCM gives confidentiality plus tamper detection.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { env } from "./env";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function key(): Buffer {
  const raw = env().TOKEN_ENCRYPTION_KEY;
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes. " +
        "Generate one with: openssl rand -base64 32",
    );
  }
  return buf;
}

/** Encrypt to a self-describing "v1.<iv>.<tag>.<ciphertext>" base64url string. */
export function encrypt(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [
    "v1",
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decrypt(payload: string): string {
  const parts = payload.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Malformed ciphertext: expected v1.<iv>.<tag>.<data>.");
  }

  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const data = Buffer.from(parts[3], "base64url");

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Malformed ciphertext: bad IV or auth tag length.");
  }

  const decipher = createDecipheriv(ALGORITHM, key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

/**
 * Generate a user-scoped MCP API key.
 * Returned as a plaintext key (shown to the user exactly once) plus the SHA-256
 * hash that is what we actually persist — same discipline as password storage.
 */
export function generateApiKey(): { plaintext: string; hash: string } {
  const plaintext = `mcp_${randomBytes(32).toString("base64url")}`;
  return { plaintext, hash: hashApiKey(plaintext) };
}

export function hashApiKey(plaintext: string): string {
  return createHash("sha256").update(plaintext, "utf8").digest("hex");
}

/** Constant-time comparison, so key checks cannot be timed. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
