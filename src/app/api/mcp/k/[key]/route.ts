/**
 * Path-authenticated MCP endpoint.
 *
 * Functionally identical to /api/mcp, but carries the user-scoped key in the
 * URL for MCP hosts whose connector UI cannot attach a custom Authorization
 * header. The key is still a per-user credential that can be rotated or
 * revoked at any time from the Connect page.
 *
 * Prefer the bearer-header form at /api/mcp wherever the host supports it:
 * URLs are more likely to end up in logs and browser history than headers are.
 */
import {
  handleMcpDelete,
  handleMcpGet,
  handleMcpOptions,
  handleMcpPost,
} from "@/lib/mcp/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

type Ctx = { params: Promise<{ key: string }> };

export async function POST(request: Request, ctx: Ctx) {
  const { key } = await ctx.params;
  return handleMcpPost(request, key);
}

export async function GET() {
  return handleMcpGet();
}

export async function DELETE() {
  return handleMcpDelete();
}

export async function OPTIONS() {
  return handleMcpOptions();
}
