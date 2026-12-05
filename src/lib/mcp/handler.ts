/**
 * The MCP request handler, shared by the header-authenticated `/api/mcp`
 * endpoint and the path-authenticated `/api/mcp/k/<key>` variant.
 */
import { env, workingHoursFromEnv } from "@/lib/env";
import { type Actor } from "@/lib/calendar-service";
import { UnauthorizedError, actorFromApiKey, bearerFrom } from "@/lib/actor";
import { describeGoogleError } from "@/lib/google";
import {
  type JsonRpcRequest,
  type JsonRpcResponse,
  PROTOCOL_VERSION,
  RPC_ERRORS,
  SUPPORTED_PROTOCOL_VERSIONS,
  errorResult,
  isNotification,
  rpcError,
  rpcResult,
} from "./protocol";
import { TOOLS_BY_NAME, toolListPayload } from "./tools";

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Accept",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

function serverInstructions(): string {
  const wh = workingHoursFromEnv();
  return [
    "This server manages a SHARED Google Calendar used by multiple people.",
    "",
    "Rules to follow:",
    "1. Resolve relative dates with get_current_time before booking anything.",
    "2. Before creating or moving an event you may call check_availability, but create_event and",
    "   update_event already run conflict detection themselves — a clash never silently double-books.",
    "3. When a tool reports a conflict, tell the user plainly WHO holds the overlapping slot and WHEN,",
    "   read out the alternative slots it returned, and wait for the user to pick one before retrying.",
    "4. Use find_event to turn a spoken event name into an id before update_event or delete_event.",
    "5. Never set force=true unless the user has been told about the clash and explicitly insists.",
    `6. Bookable working hours are ${wh.start}–${wh.end} local time; suggestions stay inside them.`,
    "7. Back-to-back bookings are legal: 14:00–15:00 and 15:00–16:00 do not conflict.",
  ].join("\n");
}

/** Authenticate, returning a 401 body the host can surface to the user. */
async function authenticate(
  request: Request,
  pathKey?: string,
): Promise<Actor> {
  const key = pathKey ?? bearerFrom(request);
  if (!key) {
    throw new UnauthorizedError(
      "Missing credentials. Send 'Authorization: Bearer <your API key>'. " +
        "Generate a key from the Connect page of the web app.",
    );
  }
  return actorFromApiKey(key);
}

async function dispatch(
  req: JsonRpcRequest,
  request: Request,
  pathKey: string | undefined,
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;

  switch (req.method) {
    case "initialize": {
      const requested = (req.params?.protocolVersion as string) ?? PROTOCOL_VERSION;
      const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : PROTOCOL_VERSION;

      return rpcResult(id, {
        protocolVersion: negotiated,
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: "shared-calendar",
          title: "Shared Team Calendar",
          version: "1.0.0",
        },
        instructions: serverInstructions(),
      });
    }

    // Notifications carry no id and must produce no response body.
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;

    case "ping":
      return rpcResult(id, {});

    // Hosts probe these even when the server advertises no such capability.
    case "resources/list":
      return rpcResult(id, { resources: [] });
    case "resources/templates/list":
      return rpcResult(id, { resourceTemplates: [] });
    case "prompts/list":
      return rpcResult(id, { prompts: [] });

    case "tools/list":
      return rpcResult(id, toolListPayload());

    case "tools/call": {
      const name = req.params?.name;
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;

      if (typeof name !== "string") {
        return rpcError(id, RPC_ERRORS.INVALID_PARAMS, "tools/call requires a tool name.");
      }

      const tool = TOOLS_BY_NAME.get(name);
      if (!tool) {
        return rpcError(id, RPC_ERRORS.METHOD_NOT_FOUND, `Unknown tool: ${name}`);
      }

      // Authenticate lazily: initialize and tools/list stay open so a host can
      // discover the server, but nothing touching the calendar runs unauthenticated.
      let actor: Actor;
      try {
        actor = await authenticate(request, pathKey);
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          return rpcResult(id, errorResult(err.message));
        }
        // An infrastructure failure here (database unreachable, bad config) is
        // NOT an authentication problem; reporting it as one sends whoever is
        // debugging in entirely the wrong direction.
        console.error("[mcp] authentication lookup failed", err);
        return rpcResult(
          id,
          errorResult(
            "The calendar server could not verify that key because a backend service is unavailable. " +
              "This is a server-side problem, not a bad key. Try again shortly.",
          ),
        );
      }

      try {
        const result = await tool.handler(args, actor);
        return rpcResult(id, result);
      } catch (err) {
        // Tool failures come back as isError results, not transport errors, so
        // the model can explain the problem and retry instead of hard-failing.
        const described = describeGoogleError(err);
        const message =
          err instanceof Error && err.name === "ZodError"
            ? `Those arguments were not valid for ${name}. ${err.message}`
            : described.message;

        console.error(`[mcp] tool ${name} failed`, err);
        return rpcResult(id, errorResult(message));
      }
    }

    default:
      return rpcError(id, RPC_ERRORS.METHOD_NOT_FOUND, `Unsupported method: ${req.method}`);
  }
}

function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      ...(body === null ? {} : { "Content-Type": "application/json" }),
      "Cache-Control": "no-store",
      ...extra,
    },
  });
}

/** POST handler: accepts a single JSON-RPC message or a batch. */
export async function handleMcpPost(request: Request, pathKey?: string) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse(
      rpcError(null, RPC_ERRORS.PARSE_ERROR, "Request body was not valid JSON."),
      400,
    );
  }

  const isBatch = Array.isArray(payload);
  const messages = (isBatch ? payload : [payload]) as JsonRpcRequest[];

  if (messages.length === 0) {
    return jsonResponse(
      rpcError(null, RPC_ERRORS.INVALID_REQUEST, "Empty JSON-RPC batch."),
      400,
    );
  }

  const responses: JsonRpcResponse[] = [];

  for (const message of messages) {
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0") {
      responses.push(
        rpcError(null, RPC_ERRORS.INVALID_REQUEST, "Expected a JSON-RPC 2.0 message."),
      );
      continue;
    }

    try {
      const response = await dispatch(message, request, pathKey);
      if (response && !isNotification(message)) responses.push(response);
    } catch (err) {
      console.error("[mcp] dispatch failed", err);
      responses.push(
        rpcError(
          message.id ?? null,
          RPC_ERRORS.INTERNAL_ERROR,
          err instanceof Error ? err.message : "Internal error.",
        ),
      );
    }
  }

  // Notification-only payloads get 202 Accepted with no body, per the spec.
  if (responses.length === 0) {
    return new Response(null, {
      status: 202,
      headers: { ...CORS_HEADERS, "MCP-Protocol-Version": PROTOCOL_VERSION },
    });
  }

  return jsonResponse(isBatch ? responses : responses[0]);
}

/**
 * GET is only used for server-initiated SSE streams. This server is stateless
 * and never pushes, so it declines cleanly rather than holding a connection.
 */
export function handleMcpGet() {
  return new Response(
    JSON.stringify(
      rpcError(null, RPC_ERRORS.METHOD_NOT_FOUND, "This server does not offer an SSE stream."),
    ),
    {
      status: 405,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json", Allow: "POST, OPTIONS" },
    },
  );
}

/** DELETE ends a session. Stateless server: nothing to tear down. */
export function handleMcpDelete() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function handleMcpOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export { env };
