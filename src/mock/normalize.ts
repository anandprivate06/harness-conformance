import type { WireFormat } from "../types.js";

/** A tool result as seen by the model, regardless of wire format. */
export interface NormalizedToolResult {
  callId: string;
  content: string;
  /** Anthropic `is_error`. Undefined for OpenAI (the format has no error flag). */
  isError?: boolean;
}

export interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface NormalizedMessage {
  role: "user" | "assistant" | "tool";
  /** Plain text of the message, excluding tool results. */
  text: string;
  toolCalls?: NormalizedToolCall[];
  toolResults?: NormalizedToolResult[];
}

export interface NormalizedRequest {
  format: WireFormat;
  model?: string;
  /** Concatenated system/developer instructions. */
  system: string;
  messages: NormalizedMessage[];
  /** Names of the tools offered in this request. */
  toolNames: string[];
  stream: boolean;
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Text of OpenAI/Anthropic content: a string or an array of text parts/blocks. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (isObj(part) && typeof part.text === "string" && part.type !== "tool_result") {
          return part.text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

function normalizeOpenAI(body: Json): NormalizedRequest {
  const messages: NormalizedMessage[] = [];
  const system: string[] = [];
  for (const m of Array.isArray(body.messages) ? body.messages : []) {
    if (!isObj(m)) continue;
    const role = m.role;
    if (role === "system" || role === "developer") {
      system.push(textOf(m.content));
    } else if (role === "tool") {
      messages.push({
        role: "tool",
        text: "",
        toolResults: [{ callId: String(m.tool_call_id ?? ""), content: textOf(m.content) }],
      });
    } else if (role === "assistant") {
      const toolCalls = Array.isArray(m.tool_calls)
        ? m.tool_calls.filter(isObj).map((tc) => {
            const fn = isObj(tc.function) ? tc.function : {};
            return {
              id: String(tc.id ?? ""),
              name: String(fn.name ?? ""),
              arguments: typeof fn.arguments === "string" ? fn.arguments : "",
            };
          })
        : undefined;
      messages.push({ role: "assistant", text: textOf(m.content), toolCalls });
    } else {
      messages.push({ role: "user", text: textOf(m.content) });
    }
  }
  const toolNames = Array.isArray(body.tools)
    ? body.tools
        .filter(isObj)
        .map((t) => (isObj(t.function) ? String(t.function.name ?? "") : String(t.name ?? "")))
    : [];
  return {
    format: "openai",
    model: typeof body.model === "string" ? body.model : undefined,
    system: system.join("\n"),
    messages,
    toolNames,
    stream: body.stream === true,
  };
}

function normalizeAnthropic(body: Json): NormalizedRequest {
  const messages: NormalizedMessage[] = [];
  for (const m of Array.isArray(body.messages) ? body.messages : []) {
    if (!isObj(m)) continue;
    const role = m.role === "assistant" ? "assistant" : "user";
    const blocks = Array.isArray(m.content) ? m.content.filter(isObj) : [];
    const toolCalls = blocks
      .filter((b) => b.type === "tool_use")
      .map((b) => ({
        id: String(b.id ?? ""),
        name: String(b.name ?? ""),
        arguments: JSON.stringify(b.input ?? {}),
      }));
    const toolResults = blocks
      .filter((b) => b.type === "tool_result")
      .map((b) => ({
        callId: String(b.tool_use_id ?? ""),
        content: textOf(b.content),
        isError: b.is_error === true,
      }));
    messages.push({
      role,
      text: textOf(m.content),
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      toolResults: toolResults.length > 0 ? toolResults : undefined,
    });
  }
  const system = typeof body.system === "string" ? body.system : textOf(body.system);
  const toolNames = Array.isArray(body.tools)
    ? body.tools.filter(isObj).map((t) => String(t.name ?? ""))
    : [];
  return {
    format: "anthropic",
    model: typeof body.model === "string" ? body.model : undefined,
    system,
    messages,
    toolNames,
    stream: body.stream === true,
  };
}

export function normalizeRequest(format: WireFormat, body: unknown): NormalizedRequest {
  const obj = isObj(body) ? body : {};
  return format === "openai" ? normalizeOpenAI(obj) : normalizeAnthropic(obj);
}

/** All tool results in a request, in order. */
export function toolResultsOf(req: NormalizedRequest): NormalizedToolResult[] {
  return req.messages.flatMap((m) => m.toolResults ?? []);
}

const ERROR_WORDS =
  /\b(error|errors|invalid|denied|deny|not executed|not allowed|not permitted|not available|unknown tool|fail|failed|failure|refused|rejected|exception)\b/i;

/**
 * Whether a tool result tells the model the call did not succeed.
 * Anthropic: `is_error: true`. OpenAI has no flag, so the content must say so (spec §3.3).
 */
export function indicatesError(result: NormalizedToolResult): boolean {
  return result.isError === true || ERROR_WORDS.test(result.content);
}
