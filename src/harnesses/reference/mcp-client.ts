import type { CallToolOptions, ToolCallResult, ToolSpec } from "../../types.js";

export class McpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "McpError";
  }
}

/**
 * Minimal MCP client over HTTP POST (JSON-RPC 2.0, one JSON response per request).
 * Enough for the mock registry; it does not implement SSE streams or sessions.
 */
export class SimpleMcpClient {
  private nextId = 1;

  constructor(
    private readonly url: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async rpc(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    const id = this.nextId++;
    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal,
    });
    const body = (await res.json()) as {
      result?: unknown;
      error?: { code: number; message: string };
    };
    if (body.error) throw new McpError(body.error.code, body.error.message);
    return body.result;
  }

  async initialize(): Promise<void> {
    await this.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "harness-conformance-reference", version: "0.1.0" },
    });
    await this.fetchImpl(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
  }

  async listTools(): Promise<ToolSpec[]> {
    const result = (await this.rpc("tools/list", {})) as { tools?: ToolSpec[] };
    return result.tools ?? [];
  }

  async callTool(name: string, args: unknown, opts: CallToolOptions = {}): Promise<ToolCallResult> {
    const params: Record<string, unknown> = { name, arguments: args };
    if (opts.callId) params._meta = { callId: opts.callId };
    return (await this.rpc("tools/call", params, opts.signal)) as ToolCallResult;
  }
}
