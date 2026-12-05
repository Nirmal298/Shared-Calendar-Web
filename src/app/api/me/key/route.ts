import { requireWebActor } from "@/lib/actor";
import { users, ensureIndexes } from "@/lib/db";
import { generateApiKey } from "@/lib/crypto";
import { handleError, ok } from "@/lib/http";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/me/key — mint (or rotate) this user's MCP bearer key.
 *
 * The plaintext key is returned exactly once and never stored; only its
 * SHA-256 hash is persisted. Minting again invalidates the previous key.
 * Only a signed-in browser session may call this — a key cannot mint a key.
 */
export async function POST() {
  try {
    const actor = await requireWebActor();
    await ensureIndexes();

    const { plaintext, hash } = generateApiKey();
    const col = await users();

    await col.updateOne(
      { email: actor.email },
      {
        $set: {
          apiKeyHash: hash,
          apiKeyCreatedAt: new Date(),
          apiKeyLastUsedAt: undefined,
          updatedAt: new Date(),
        },
      },
    );

    return ok({
      apiKey: plaintext,
      endpoint: `${env().APP_BASE_URL.replace(/\/$/, "")}/api/mcp`,
      note: "Copy this now — it is shown only once. Minting a new key revokes the old one.",
    });
  } catch (err) {
    return handleError(err);
  }
}

/** DELETE /api/me/key — revoke without issuing a replacement. */
export async function DELETE() {
  try {
    const actor = await requireWebActor();
    const col = await users();
    await col.updateOne(
      { email: actor.email },
      { $unset: { apiKeyHash: "", apiKeyCreatedAt: "", apiKeyLastUsedAt: "" } },
    );
    return ok({ revoked: true });
  } catch (err) {
    return handleError(err);
  }
}
