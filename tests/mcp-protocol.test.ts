import { describe, it, expect } from "vitest";
import {
  PROTOCOL_VERSION,
  RPC_ERRORS,
  SUPPORTED_PROTOCOL_VERSIONS,
  errorResult,
  isNotification,
  rpcError,
  rpcResult,
  textResult,
} from "@/lib/mcp/protocol";
import { TOOLS, TOOLS_BY_NAME, toolListPayload } from "@/lib/mcp/tools";

describe("JSON-RPC envelope", () => {
  it("builds a well-formed success response", () => {
    expect(rpcResult(1, { ok: true })).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { ok: true },
    });
  });

  it("builds a well-formed error response", () => {
    const err = rpcError(2, RPC_ERRORS.METHOD_NOT_FOUND, "nope");
    expect(err).toEqual({
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32601, message: "nope" },
    });
  });

  it("treats a missing or null id as a notification", () => {
    expect(isNotification({ jsonrpc: "2.0", method: "notifications/initialized" })).toBe(true);
    expect(isNotification({ jsonrpc: "2.0", id: null, method: "x" })).toBe(true);
    expect(isNotification({ jsonrpc: "2.0", id: 0, method: "x" })).toBe(false);
    expect(isNotification({ jsonrpc: "2.0", id: "abc", method: "x" })).toBe(false);
  });
});

describe("tool results", () => {
  it("wraps text in a content block", () => {
    expect(textResult("hello")).toEqual({ content: [{ type: "text", text: "hello" }] });
  });

  it("attaches structured content when given", () => {
    const r = textResult("hi", { a: 1 });
    expect(r.structuredContent).toEqual({ a: 1 });
  });

  it("marks errors with isError so the model can recover", () => {
    expect(errorResult("bad")).toEqual({
      content: [{ type: "text", text: "bad" }],
      isError: true,
    });
  });
});

describe("protocol version negotiation", () => {
  it("advertises a version it also claims to support", () => {
    expect(SUPPORTED_PROTOCOL_VERSIONS).toContain(PROTOCOL_VERSION);
  });
});

describe("tool catalogue", () => {
  const payload = toolListPayload();

  it("exposes exactly the tools the skill documents", () => {
    expect(payload.tools.map((t) => t.name).sort()).toEqual(
      [
        "check_availability",
        "create_event",
        "delete_event",
        "find_event",
        "get_current_time",
        "list_events",
        "update_event",
      ].sort(),
    );
  });

  it("covers all three mandatory voice operations", () => {
    for (const required of ["create_event", "update_event", "delete_event"]) {
      expect(TOOLS_BY_NAME.has(required)).toBe(true);
    }
  });

  it("gives every tool a valid JSON Schema object", () => {
    for (const tool of payload.tools) {
      expect(tool.inputSchema).toHaveProperty("type", "object");
      expect(tool.inputSchema).toHaveProperty("properties");
    }
  });

  it("declares every required field as a real property", () => {
    for (const tool of payload.tools) {
      const schema = tool.inputSchema as {
        properties: Record<string, unknown>;
        required?: string[];
      };
      for (const name of schema.required ?? []) {
        expect(Object.keys(schema.properties)).toContain(name);
      }
    }
  });

  it("describes every tool well enough for a model to choose it", () => {
    for (const tool of TOOLS) {
      expect(tool.description.length).toBeGreaterThan(60);
      expect(tool.title.length).toBeGreaterThan(0);
    }
  });

  it("warns the model about force in both mutating tools", () => {
    for (const name of ["create_event", "update_event"]) {
      expect(TOOLS_BY_NAME.get(name)!.description).toMatch(/force/i);
    }
  });

  it("has no duplicate tool names", () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
