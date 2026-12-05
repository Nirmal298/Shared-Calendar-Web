#!/usr/bin/env node
/**
 * Claude Desktop stdio bridge.
 *
 * Claude Desktop speaks MCP over stdio; the deployed calendar server speaks
 * Streamable HTTP. This process is the adapter between the two: it reads
 * newline-delimited JSON-RPC from stdin, forwards each message to the remote
 * /mcp endpoint with the user's bearer token attached, and writes the reply
 * back to stdout.
 *
 * It holds no logic of its own — all conflict detection stays server-side, so
 * this bridge can never disagree with the web app.
 *
 * Deliberately dependency-free: Claude Desktop launches it with `node`, and a
 * bridge that needs `npm install` first is a bridge that breaks on a new
 * machine.
 *
 * Configure in claude_desktop_config.json:
 *
 *   {
 *     "mcpServers": {
 *       "shared-calendar": {
 *         "command": "node",
 *         "args": ["C:/absolute/path/to/mcp-stdio/server.mjs"],
 *         "env": {
 *           "CALENDAR_API_URL": "https://your-app.vercel.app/api/mcp",
 *           "CALENDAR_API_KEY": "mcp_your_key_here"
 *         }
 *       }
 *     }
 *   }
 */

import { createInterface } from "node:readline";
import process from "node:process";

const ENDPOINT = process.env.CALENDAR_API_URL;
const API_KEY = process.env.CALENDAR_API_KEY;

/** Diagnostics go to stderr; stdout carries protocol traffic only. */
const log = (...args) => console.error("[shared-calendar-bridge]", ...args);

if (!ENDPOINT || !API_KEY) {
  log(
    "Missing configuration. Set CALENDAR_API_URL (your .../api/mcp endpoint) " +
      "and CALENDAR_API_KEY (generated on the web app's Connect page) in the " +
      "server's `env` block in claude_desktop_config.json.",
  );
  process.exit(1);
}

const REQUEST_TIMEOUT_MS = 60_000;

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

async function forward(message) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify(message),
      signal: controller.signal,
    });

    // 202 Accepted: the server took a notification and has nothing to say.
    if (response.status === 202) return null;

    const text = await response.text();
    if (!text) return null;

    try {
      return JSON.parse(text);
    } catch {
      return rpcError(
        message.id,
        -32603,
        `The calendar server returned a non-JSON response (HTTP ${response.status}).`,
      );
    }
  } catch (err) {
    const reason =
      err?.name === "AbortError"
        ? `the calendar server did not respond within ${REQUEST_TIMEOUT_MS / 1000}s`
        : err?.message ?? "unknown network error";
    log("request failed:", reason);
    return rpcError(message.id, -32603, `Could not reach the calendar server: ${reason}.`);
  } finally {
    clearTimeout(timer);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    send(rpcError(null, -32700, "Bridge received invalid JSON on stdin."));
    return;
  }

  const response = await forward(message);

  // A notification (no id) never gets a reply, even if one arrives.
  const isNotification = message.id === undefined || message.id === null;
  if (response && !isNotification) send(response);
});

rl.on("close", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));

log(`ready — proxying stdio to ${ENDPOINT}`);
