/**
 * Remote MCP endpoint — Streamable HTTP.
 *
 * Add this URL as a Custom Connector in claude.ai (or Claude Desktop), with an
 * `Authorization: Bearer <key>` header carrying the key minted on the Connect
 * page. The key is user-scoped, so Claude acts as that specific person and
 * their bookings are attributed to them on the shared calendar.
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

export async function POST(request: Request) {
  return handleMcpPost(request);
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
