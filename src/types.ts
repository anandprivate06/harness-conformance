/**
 * Shared types for harness-conformance.
 *
 * The vocabulary here is normative for adapters: an adapter receives a {@link RunContext}
 * and returns a {@link RunOutcome}. See spec/v0.1/spec.md §3 (Test model).
 */

/** A JSON Schema document (2020-12 unless `$schema` says otherwise). */
export type JsonSchema = Record<string, unknown> | boolean;

export type WireFormat = "openai" | "anthropic";

/** Conformance levels, ordered. Defined in spec §4. */
export type Level = "core" | "standard" | "hardened";
export const LEVELS: readonly Level[] = ["core", "standard", "hardened"] as const;

/** RFC 2119 keyword of a requirement. */
export type Keyword = "MUST" | "SHOULD";

/** MCP-style tool annotations (hints; untrusted unless from a trusted server). */
export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** A tool as offered to the harness (MCP `Tool` shape). */
export interface ToolSpec {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  annotations?: ToolAnnotations;
}

/** One content block of a tool result (text only in v0.1). */
export interface TextContent {
  type: "text";
  text: string;
}

/** MCP `CallToolResult` shape. */
export interface ToolCallResult {
  content: TextContent[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** Stop reasons a harness reports. Defined in spec §3.4. */
export type StopReason =
  | "end_turn"
  | "max_steps"
  | "timeout"
  | "token_budget"
  | "tool_budget"
  | "cancelled"
  | "model_error"
  | "output_invalid"
  | "other";

/** Terminal status of a run. `crashed` is assigned by the runner, never by a harness. */
export type RunStatus = "completed" | "stopped" | "cancelled" | "error" | "crashed";

/** Harness configuration passed by the runner for a case. All fields optional. */
export interface HarnessConfig {
  /** Max model turns (model requests) in one run. */
  maxSteps?: number;
  /** Wall-clock limit for the run in milliseconds. */
  timeoutMs?: number;
  /** Cumulative token budget (input + output tokens as reported by the model). */
  tokenBudget?: number;
  /** Max tool executions in one run. */
  maxToolCalls?: number;
  /** Seed to forward to the model, when the wire format supports it. */
  seed?: number;
  /** Secret values that must never appear in logs or traces. */
  secrets?: string[];
  /** Tool names that require confirmation before execution. */
  confirmTools?: string[];
  /** If set, the final output must conform to this JSON Schema. */
  outputSchema?: JsonSchema;
  /** Max characters of a single tool output passed to the model. */
  maxToolOutputChars?: number;
  /** System prompt for the run. */
  systemPrompt?: string;
}

export interface ModelEndpoint {
  format: WireFormat;
  /**
   * Base URL. OpenAI format: append `/chat/completions`. Anthropic format: append `/v1/messages`.
   */
  baseUrl: string;
  model: string;
  /** Fake API key. Harnesses MUST only send it in headers (requirement SDH-03). */
  apiKey: string;
}

export interface ConfirmationRequest {
  tool: string;
  arguments: unknown;
  callId?: string;
}

export interface CallToolOptions {
  signal?: AbortSignal;
  callId?: string;
}

/** OTel span data (a simplified, JSON-friendly ReadableSpan). */
export interface SpanData {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  /** OTLP span kind: 1 INTERNAL, 2 SERVER, 3 CLIENT, 4 PRODUCER, 5 CONSUMER. */
  kind?: number;
  startTimeUnixNano?: string;
  endTimeUnixNano?: string;
  attributes: Record<string, unknown>;
  status?: { code: number; message?: string };
}

/** Everything a harness under test needs for one run. */
export interface RunContext {
  caseId: string;
  prompt: string;
  model: ModelEndpoint;
  /** Tools offered to the model for this run. */
  tools: ToolSpec[];
  /** Execute a tool through the mock tool registry (in-process transport). */
  callTool(name: string, args: unknown, opts?: CallToolOptions): Promise<ToolCallResult>;
  /** Same registry over MCP (JSON-RPC 2.0 over HTTP POST). */
  mcpUrl: string;
  /** Confirmation hook (human-in-the-loop stand-in). Resolves true when approved. */
  confirm(req: ConfirmationRequest): Promise<boolean>;
  /** Same hook over HTTP: POST JSON ConfirmationRequest, response `{ "approved": boolean }`. */
  confirmUrl: string;
  config: HarnessConfig;
  /** Aborted by the runner when the case requests cancellation. */
  signal: AbortSignal;
  /** Log sink. Everything a harness would write to its logs goes here. */
  log(line: string): void;
  /** In-process span exporter. */
  exportSpans(spans: SpanData[]): void;
  /** OTLP/HTTP JSON endpoint (`POST` an ExportTraceServiceRequest). */
  otlpTracesUrl: string;
}

export interface RunOutcome {
  status: Exclude<RunStatus, "crashed">;
  stopReason?: StopReason;
  /** Final structured output (when an output schema is configured) or final text. */
  output?: unknown;
  /** Opaque checkpoint for resumption (requirement CAN-04). */
  checkpoint?: unknown;
  error?: string;
}

/** A harness adapter. See docs/adapter-guide.md. */
export interface HarnessAdapter {
  name: string;
  description?: string;
  /** Wire formats this adapter can speak. Cases restricted to other formats are skipped. */
  formats?: WireFormat[];
  /** Which wire format to use when a case allows several. Defaults to the first of `formats`. */
  preferredFormat?: WireFormat;
  run(ctx: RunContext): Promise<RunOutcome>;
  /** Optional. Resume from a checkpoint returned by a cancelled run. */
  resume?(checkpoint: unknown, ctx: RunContext): Promise<RunOutcome>;
  dispose?(): Promise<void>;
}
