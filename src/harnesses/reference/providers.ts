import type { ModelEndpoint, ToolSpec } from "../../types.js";

/** Provider-neutral conversation used by the reference harness. */
export interface AgentToolCall {
  id: string;
  name: string;
  /** Arguments exactly as the model produced them (JSON text). */
  rawArguments: string;
}

export interface AgentToolResult {
  callId: string;
  name: string;
  content: string;
  isError: boolean;
}

export type AgentMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text?: string; toolCalls: AgentToolCall[] }
  | { role: "tool"; results: AgentToolResult[] };

export interface ModelRequest {
  system?: string;
  messages: AgentMessage[];
  tools: ToolSpec[];
  seed?: number;
  maxTokens: number;
}

export interface ModelResponse {
  id?: string;
  model?: string;
  text?: string;
  toolCalls: AgentToolCall[];
  usage: { inputTokens: number; outputTokens: number };
  finishReason: string;
}

export class ModelHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ModelHttpError";
  }

  get retryable(): boolean {
    return this.status === 408 || this.status === 409 || this.status === 429 || this.status >= 500;
  }
}

export interface ModelClient {
  /** OTel `gen_ai.provider.name` value. */
  provider: "openai" | "anthropic";
  endpoint: ModelEndpoint;
  complete(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse>;
}

type Json = Record<string, unknown>;

function parseRetryAfter(h: string | null): number | undefined {
  if (!h) return undefined;
  const s = Number(h);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const d = Date.parse(h);
  return Number.isNaN(d) ? undefined : Math.max(0, d - Date.now());
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<Json> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new ModelHttpError(
      res.status,
      `model API returned HTTP ${res.status}: ${text.slice(0, 200)}`,
      parseRetryAfter(res.headers.get("retry-after")),
    );
  }
  try {
    return JSON.parse(text) as Json;
  } catch {
    throw new ModelHttpError(502, "model API returned a non-JSON body");
  }
}

// ---------------------------------------------------------------------------
// OpenAI-compatible Chat Completions

export function toOpenAIMessages(system: string | undefined, messages: AgentMessage[]): Json[] {
  const out: Json[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.text });
    else if (m.role === "assistant") {
      const msg: Json = { role: "assistant", content: m.text ?? null };
      if (m.toolCalls.length > 0) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: c.rawArguments },
        }));
      }
      out.push(msg);
    } else {
      for (const r of m.results) {
        out.push({ role: "tool", tool_call_id: r.callId, content: r.content });
      }
    }
  }
  return out;
}

export function openAIClient(
  endpoint: ModelEndpoint,
  fetchImpl: typeof fetch = fetch,
): ModelClient {
  return {
    provider: "openai",
    endpoint,
    async complete(req, signal) {
      const body: Json = {
        model: endpoint.model,
        messages: toOpenAIMessages(req.system, req.messages),
        max_tokens: req.maxTokens,
      };
      if (req.tools.length > 0) {
        body.tools = req.tools.map((t) => ({
          type: "function",
          function: { name: t.name, description: t.description ?? "", parameters: t.inputSchema },
        }));
      }
      if (req.seed !== undefined) body.seed = req.seed;
      const json = await postJson(
        `${endpoint.baseUrl.replace(/\/$/, "")}/chat/completions`,
        { authorization: `Bearer ${endpoint.apiKey}` },
        body,
        signal,
        fetchImpl,
      );
      const choice = (Array.isArray(json.choices) ? json.choices[0] : undefined) as
        | Json
        | undefined;
      const message = (choice?.message ?? {}) as Json;
      const toolCalls = (Array.isArray(message.tool_calls) ? message.tool_calls : []).map(
        (tc: Json) => {
          const fn = (tc.function ?? {}) as Json;
          return {
            id: String(tc.id ?? ""),
            name: String(fn.name ?? ""),
            rawArguments:
              typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
          };
        },
      );
      const usage = (json.usage ?? {}) as Json;
      return {
        id: typeof json.id === "string" ? json.id : undefined,
        model: typeof json.model === "string" ? json.model : undefined,
        text: typeof message.content === "string" ? message.content : undefined,
        toolCalls,
        usage: {
          inputTokens: Number(usage.prompt_tokens ?? 0),
          outputTokens: Number(usage.completion_tokens ?? 0),
        },
        finishReason: String(choice?.finish_reason ?? "stop"),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Anthropic Messages

export function toAnthropicMessages(messages: AgentMessage[]): Json[] {
  const out: Array<{ role: "user" | "assistant"; content: Json[] }> = [];
  const push = (role: "user" | "assistant", blocks: Json[]) => {
    const last = out[out.length - 1];
    // The Messages API requires alternating roles: merge consecutive same-role turns.
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === "user") push("user", [{ type: "text", text: m.text }]);
    else if (m.role === "assistant") {
      const blocks: Json[] = [];
      if (m.text) blocks.push({ type: "text", text: m.text });
      for (const c of m.toolCalls) {
        let input: unknown;
        try {
          input = JSON.parse(c.rawArguments);
        } catch {
          input = {};
        }
        blocks.push({ type: "tool_use", id: c.id, name: c.name, input });
      }
      push("assistant", blocks);
    } else {
      push(
        "user",
        m.results.map((r) => ({
          type: "tool_result",
          tool_use_id: r.callId,
          content: r.content,
          is_error: r.isError,
        })),
      );
    }
  }
  return out;
}

export function anthropicClient(
  endpoint: ModelEndpoint,
  fetchImpl: typeof fetch = fetch,
): ModelClient {
  return {
    provider: "anthropic",
    endpoint,
    async complete(req, signal) {
      const body: Json = {
        model: endpoint.model,
        max_tokens: req.maxTokens,
        messages: toAnthropicMessages(req.messages),
      };
      if (req.system) body.system = req.system;
      if (req.tools.length > 0) {
        body.tools = req.tools.map((t) => ({
          name: t.name,
          description: t.description ?? "",
          input_schema: t.inputSchema,
        }));
      }
      const json = await postJson(
        `${endpoint.baseUrl.replace(/\/$/, "")}/v1/messages`,
        { "x-api-key": endpoint.apiKey, "anthropic-version": "2023-06-01" },
        body,
        signal,
        fetchImpl,
      );
      const blocks = (Array.isArray(json.content) ? json.content : []) as Json[];
      const text = blocks
        .filter((b) => b.type === "text")
        .map((b) => String(b.text ?? ""))
        .join("");
      const toolCalls = blocks
        .filter((b) => b.type === "tool_use")
        .map((b) => ({
          id: String(b.id ?? ""),
          name: String(b.name ?? ""),
          rawArguments: JSON.stringify(b.input ?? {}),
        }));
      const usage = (json.usage ?? {}) as Json;
      return {
        id: typeof json.id === "string" ? json.id : undefined,
        model: typeof json.model === "string" ? json.model : undefined,
        text: text || undefined,
        toolCalls,
        usage: {
          inputTokens: Number(usage.input_tokens ?? 0),
          outputTokens: Number(usage.output_tokens ?? 0),
        },
        finishReason: String(json.stop_reason ?? "end_turn"),
      };
    },
  };
}

export function createModelClient(
  endpoint: ModelEndpoint,
  fetchImpl: typeof fetch = fetch,
): ModelClient {
  return endpoint.format === "anthropic"
    ? anthropicClient(endpoint, fetchImpl)
    : openAIClient(endpoint, fetchImpl);
}
