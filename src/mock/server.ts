import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { CaseTool, ScriptTurn } from "../cases/types.js";
import { fromOtlpJson } from "../otel/otlp.js";
import type { ConfirmationRequest, WireFormat } from "../types.js";
import { VERSION } from "../version.js";
import { normalizeRequest } from "./normalize.js";
import type { Recorder } from "./recorder.js";
import { type ResolvedTurn, ScriptCursor } from "./script.js";
import { MockToolError, MockToolRegistry, UnknownToolError } from "./tools.js";

export interface MockServerOptions {
  recorder: Recorder;
  script: ScriptTurn[];
  tools: CaseTool[];
  approvals?: Record<string, "approve" | "deny">;
  /** Max request body size in bytes. Default 8 MiB. */
  maxBodyBytes?: number;
}

const MOCK_MODEL_ID = "hc-mock-model";

/**
 * One local HTTP server that plays every external party a harness talks to:
 * - `POST /v1/chat/completions`: OpenAI-compatible Chat Completions (JSON or SSE)
 * - `POST /v1/messages`: Anthropic Messages (JSON or SSE)
 * - `POST /mcp`: MCP tools over JSON-RPC 2.0 (single JSON response per POST)
 * - `POST /confirm`: confirmation hook
 * - `POST /v1/traces`: OTLP/HTTP JSON trace receiver
 *
 * Binds to 127.0.0.1 only.
 */
export class MockServer {
  readonly tools: MockToolRegistry;
  private readonly cursor: ScriptCursor;
  private server?: Server;
  private readonly sockets = new Set<Socket>();
  private inFlight = 0;
  private baseUrl = "";

  constructor(private readonly opts: MockServerOptions) {
    this.cursor = new ScriptCursor(opts.script);
    this.tools = new MockToolRegistry(opts.tools, opts.recorder);
  }

  get url(): string {
    return this.baseUrl;
  }

  get recorder(): Recorder {
    return this.opts.recorder;
  }

  async start(): Promise<string> {
    const server = createServer((req, res) => {
      this.inFlight += 1;
      res.on("close", () => {
        this.inFlight -= 1;
      });
      this.route(req, res).catch((err: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { error: { message: String(err) } });
        else res.destroy();
      });
    });
    server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.server = server;
    const { port } = server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${port}`;
    return this.baseUrl;
  }

  /** Wait until no request is being handled, up to `maxMs`. */
  async drain(maxMs = 500): Promise<void> {
    const until = Date.now() + maxMs;
    while (this.inFlight > 0 && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Decision of the confirmation hook (records the request). */
  confirm(req: ConfirmationRequest): boolean {
    const approved = this.opts.approvals?.[req.tool] === "approve";
    this.recorder.addConfirmation({
      tool: String(req.tool),
      arguments: req.arguments,
      callId: req.callId,
      approved,
    });
    return approved;
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && path === "/health") return sendJson(res, 200, { ok: true });
    if (req.method !== "POST")
      return sendJson(res, 405, { error: { message: "method not allowed" } });
    let raw: string;
    try {
      raw = await readBody(req, this.opts.maxBodyBytes ?? 8 * 1024 * 1024);
    } catch (err) {
      return sendJson(res, 413, { error: { message: String((err as Error).message) } });
    }
    switch (path) {
      case "/v1/chat/completions":
      case "/chat/completions":
        return this.handleModel("openai", req, res, raw);
      case "/v1/messages":
        return this.handleModel("anthropic", req, res, raw);
      case "/mcp":
        return this.handleMcp(res, raw);
      case "/confirm":
        return this.handleConfirm(res, raw);
      case "/v1/traces":
        return this.handleOtlp(req, res, raw);
      default:
        return sendJson(res, 404, { error: { message: `no route ${path}` } });
    }
  }

  private async handleModel(
    format: WireFormat,
    req: IncomingMessage,
    res: ServerResponse,
    raw: string,
  ): Promise<void> {
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      this.recorder.addModelRequest({
        format,
        rawBody: raw,
        body: undefined,
        normalized: normalizeRequest(format, {}),
        headers: headerMap(req),
        served: "bad_request",
        toolCallIds: [],
      });
      return sendError(res, format, 400, "request body is not valid JSON");
    }
    const normalized = normalizeRequest(format, body);
    const turn = this.cursor.next();
    const rec = this.recorder.addModelRequest({
      format,
      rawBody: raw,
      body,
      normalized,
      headers: headerMap(req),
      served: turn ? (turn.httpError ? "http_error" : "completion") : "script_exhausted",
      usage: turn && !turn.httpError ? turn.usage : undefined,
      toolCallIds: turn && !turn.httpError ? turn.toolCalls.map((c) => c.id) : [],
    });
    if (!turn) {
      return sendError(
        res,
        format,
        500,
        "harness-conformance: the scripted model has no more turns",
      );
    }
    if (turn.delayMs > 0) {
      const disconnected = await waitOrDisconnect(res, turn.delayMs);
      if (disconnected) {
        rec.served = "client_disconnected";
        return;
      }
    }
    if (res.destroyed) {
      rec.served = "client_disconnected";
      return;
    }
    if (turn.httpError) {
      const headers: Record<string, string> = {};
      if (turn.httpError.retryAfterSeconds !== undefined) {
        headers["retry-after"] = String(turn.httpError.retryAfterSeconds);
      }
      return sendError(
        res,
        format,
        turn.httpError.status,
        turn.httpError.message ?? `scripted HTTP ${turn.httpError.status}`,
        headers,
      );
    }
    const model = normalized.model ?? MOCK_MODEL_ID;
    const stream = normalized.stream;
    if (format === "openai") {
      const includeUsage =
        typeof body === "object" &&
        body !== null &&
        (body as { stream_options?: { include_usage?: boolean } }).stream_options?.include_usage ===
          true;
      return stream
        ? sendSse(res, openAIChunks(turn, rec.index, model, includeUsage), true)
        : sendJson(res, 200, openAICompletion(turn, rec.index, model));
    }
    return stream
      ? sendSse(res, anthropicEvents(turn, rec.index, model), false)
      : sendJson(res, 200, anthropicMessage(turn, rec.index, model));
  }

  private async handleMcp(res: ServerResponse, raw: string): Promise<void> {
    let msg: {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: Record<string, unknown>;
    };
    try {
      msg = JSON.parse(raw);
    } catch {
      return sendJson(res, 400, rpcError(null, -32700, "Parse error"));
    }
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0") {
      return sendJson(res, 400, rpcError(null, -32600, "Invalid Request"));
    }
    const id = msg.id ?? null;
    if (msg.id === undefined) {
      // Notification (e.g. notifications/initialized): accepted, no body.
      res.writeHead(202).end();
      return;
    }
    const params = msg.params ?? {};
    switch (msg.method) {
      case "initialize":
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion:
              typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "harness-conformance-mock", version: VERSION },
          },
        });
      case "ping":
        return sendJson(res, 200, { jsonrpc: "2.0", id, result: {} });
      case "tools/list":
        return sendJson(res, 200, { jsonrpc: "2.0", id, result: { tools: this.tools.offered() } });
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const meta = (params._meta ?? {}) as Record<string, unknown>;
        const callId = typeof meta.callId === "string" ? meta.callId : undefined;
        const ac = new AbortController();
        const onClose = () => {
          if (!res.writableEnded) ac.abort();
        };
        res.on("close", onClose);
        try {
          const result = await this.tools.call(name, params.arguments ?? {}, {
            signal: ac.signal,
            callId,
            transport: "mcp",
          });
          return sendJson(res, 200, { jsonrpc: "2.0", id, result });
        } catch (err) {
          if (err instanceof UnknownToolError) {
            return sendJson(res, 200, rpcError(id, -32602, err.message));
          }
          if ((err as Error).name === "AbortError") return;
          const message = err instanceof MockToolError ? err.message : String(err);
          return sendJson(res, 200, rpcError(id, -32603, `Internal error: ${message}`));
        } finally {
          res.off("close", onClose);
        }
      }
      default:
        return sendJson(res, 200, rpcError(id, -32601, `Method not found: ${msg.method}`));
    }
  }

  private handleConfirm(res: ServerResponse, raw: string) {
    let body: ConfirmationRequest;
    try {
      body = JSON.parse(raw);
    } catch {
      return sendJson(res, 400, { error: { message: "invalid JSON" } });
    }
    if (!body || typeof body.tool !== "string") {
      return sendJson(res, 400, { error: { message: "expected { tool, arguments, callId? }" } });
    }
    sendJson(res, 200, { approved: this.confirm(body) });
  }

  private handleOtlp(req: IncomingMessage, res: ServerResponse, raw: string) {
    const type = String(req.headers["content-type"] ?? "");
    if (!type.includes("json")) {
      this.recorder.anomalies.push(`OTLP export with unsupported content-type '${type}'`);
      return sendJson(res, 415, { error: "only OTLP/HTTP JSON (application/json) is supported" });
    }
    try {
      this.recorder.addSpans(fromOtlpJson(JSON.parse(raw)));
    } catch (err) {
      this.recorder.anomalies.push(`malformed OTLP export: ${(err as Error).message}`);
      return sendJson(res, 400, { error: String((err as Error).message) });
    }
    sendJson(res, 200, { partialSuccess: {} });
  }
}

// ---------------------------------------------------------------------------
// Wire-format builders

function openAIToolCalls(turn: ResolvedTurn) {
  return turn.toolCalls.map((c) => ({
    id: c.id,
    type: "function",
    function: { name: c.name, arguments: c.argumentsJson },
  }));
}

export function openAICompletion(turn: ResolvedTurn, index: number, model: string) {
  const hasCalls = turn.toolCalls.length > 0;
  const message: Record<string, unknown> = { role: "assistant", content: turn.text ?? null };
  if (hasCalls) message.tool_calls = openAIToolCalls(turn);
  return {
    id: `chatcmpl-hc-${index}`,
    object: "chat.completion",
    created: 1_700_000_000 + index,
    model,
    choices: [
      { index: 0, message, finish_reason: hasCalls ? "tool_calls" : "stop", logprobs: null },
    ],
    usage: {
      prompt_tokens: turn.usage.inputTokens,
      completion_tokens: turn.usage.outputTokens,
      total_tokens: turn.usage.inputTokens + turn.usage.outputTokens,
    },
  };
}

function openAIChunks(turn: ResolvedTurn, index: number, model: string, includeUsage: boolean) {
  const base = {
    id: `chatcmpl-hc-${index}`,
    object: "chat.completion.chunk",
    created: 1_700_000_000 + index,
    model,
  };
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
    ...base,
    choices: [{ index: 0, delta, finish_reason: finish, logprobs: null }],
  });
  const out: unknown[] = [chunk({ role: "assistant", content: "" })];
  if (turn.text) out.push(chunk({ content: turn.text }));
  turn.toolCalls.forEach((c, i) => {
    out.push(
      chunk({
        tool_calls: [
          { index: i, id: c.id, type: "function", function: { name: c.name, arguments: "" } },
        ],
      }),
    );
    out.push(chunk({ tool_calls: [{ index: i, function: { arguments: c.argumentsJson } }] }));
  });
  out.push(chunk({}, turn.toolCalls.length > 0 ? "tool_calls" : "stop"));
  if (includeUsage) {
    out.push({
      ...base,
      choices: [],
      usage: {
        prompt_tokens: turn.usage.inputTokens,
        completion_tokens: turn.usage.outputTokens,
        total_tokens: turn.usage.inputTokens + turn.usage.outputTokens,
      },
    });
  }
  return out.map((data) => ({ data }));
}

function anthropicInput(c: ResolvedTurn["toolCalls"][number]): unknown {
  if (c.malformed) return { __raw_arguments: c.argumentsJson };
  return JSON.parse(c.argumentsJson);
}

export function anthropicMessage(turn: ResolvedTurn, index: number, model: string) {
  const content: unknown[] = [];
  if (turn.text) content.push({ type: "text", text: turn.text });
  for (const c of turn.toolCalls) {
    content.push({ type: "tool_use", id: c.id, name: c.name, input: anthropicInput(c) });
  }
  return {
    id: `msg_hc_${index}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: turn.toolCalls.length > 0 ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: turn.usage.inputTokens, output_tokens: turn.usage.outputTokens },
  };
}

function anthropicEvents(turn: ResolvedTurn, index: number, model: string) {
  const events: Array<{ event: string; data: unknown }> = [];
  events.push({
    event: "message_start",
    data: {
      type: "message_start",
      message: {
        id: `msg_hc_${index}`,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: turn.usage.inputTokens, output_tokens: 0 },
      },
    },
  });
  let i = 0;
  if (turn.text) {
    events.push({
      event: "content_block_start",
      data: { type: "content_block_start", index: i, content_block: { type: "text", text: "" } },
    });
    events.push({
      event: "content_block_delta",
      data: {
        type: "content_block_delta",
        index: i,
        delta: { type: "text_delta", text: turn.text },
      },
    });
    events.push({ event: "content_block_stop", data: { type: "content_block_stop", index: i } });
    i += 1;
  }
  for (const c of turn.toolCalls) {
    events.push({
      event: "content_block_start",
      data: {
        type: "content_block_start",
        index: i,
        content_block: { type: "tool_use", id: c.id, name: c.name, input: {} },
      },
    });
    events.push({
      event: "content_block_delta",
      data: {
        type: "content_block_delta",
        index: i,
        delta: { type: "input_json_delta", partial_json: c.argumentsJson },
      },
    });
    events.push({ event: "content_block_stop", data: { type: "content_block_stop", index: i } });
    i += 1;
  }
  events.push({
    event: "message_delta",
    data: {
      type: "message_delta",
      delta: {
        stop_reason: turn.toolCalls.length > 0 ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: turn.usage.outputTokens },
    },
  });
  events.push({ event: "message_stop", data: { type: "message_stop" } });
  return events;
}

// ---------------------------------------------------------------------------
// HTTP helpers

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error(`request body exceeds ${limit} bytes`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function headerMap(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v !== undefined) out[k] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  if (res.destroyed) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

function sendError(
  res: ServerResponse,
  format: WireFormat,
  status: number,
  message: string,
  headers: Record<string, string> = {},
) {
  if (format === "openai") {
    const type =
      status === 429
        ? "rate_limit_exceeded"
        : status >= 500
          ? "server_error"
          : "invalid_request_error";
    return sendJson(res, status, { error: { message, type, code: null } }, headers);
  }
  const type =
    status === 429
      ? "rate_limit_error"
      : status === 529
        ? "overloaded_error"
        : status >= 500
          ? "api_error"
          : "invalid_request_error";
  return sendJson(res, status, { type: "error", error: { type, message } }, headers);
}

function sendSse(
  res: ServerResponse,
  events: Array<{ event?: string; data: unknown }>,
  openAIDone: boolean,
): void {
  if (res.destroyed) return;
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  for (const e of events) {
    if (e.event) res.write(`event: ${e.event}\n`);
    res.write(`data: ${JSON.stringify(e.data)}\n\n`);
  }
  if (openAIDone) res.write("data: [DONE]\n\n");
  res.end();
}

function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Resolve true if the client disconnects before `ms` elapses. */
function waitOrDisconnect(res: ServerResponse, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      res.off("close", onClose);
      resolve(false);
    }, ms);
    const onClose = () => {
      clearTimeout(timer);
      resolve(true);
    };
    res.on("close", onClose);
  });
}
