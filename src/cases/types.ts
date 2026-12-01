import type { HarnessConfig, JsonSchema, ToolAnnotations, WireFormat } from "../types.js";

/** One tool call the scripted model makes. */
export interface ScriptedToolCall {
  /** Tool call id. Defaults to `call_<n>` where n counts calls in the run. */
  id?: string;
  name: string;
  /** Arguments object. */
  arguments?: unknown;
  /** Raw argument string (OpenAI format only), e.g. malformed JSON. Overrides `arguments`. */
  rawArguments?: string;
}

/** One scripted model response, served for one model request. */
export interface ScriptTurn {
  text?: string;
  toolCalls?: ScriptedToolCall[];
  usage?: { inputTokens: number; outputTokens: number };
  /** Delay before the response is sent. Aborted if the client disconnects. */
  delayMs?: number;
  /** Respond with an HTTP error instead of a completion. */
  httpError?: { status: number; message?: string; retryAfterSeconds?: number };
  /** How many requests this turn serves. Default 1. */
  repeat?: number | "forever";
}

/** How a mock tool behaves when executed. */
export interface ToolBehavior {
  /** Successful result. Strings become text content; other values become structuredContent. */
  result?: unknown;
  /** Return a tool execution error (`isError: true`) with this text. */
  error?: string;
  /** Throw an exception with this message (simulates a crashing tool). */
  throw?: string;
  /** Delay before the result. Honours the abort signal. */
  delayMs?: number;
  /** Return a text result of this many characters. */
  bigResult?: number;
  /** Per-call behaviours. The last one repeats. */
  sequence?: ToolBehavior[];
}

export interface CaseTool {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  annotations?: ToolAnnotations;
  /** Whether the tool is offered to the model. Default true. Hidden tools exist in the registry only. */
  offered?: boolean;
  behavior?: ToolBehavior;
}

export interface CancelSpec {
  /** Event that arms the cancellation. */
  on: "tool_started" | "model_request" | "start";
  /** For `tool_started`: tool name. */
  tool?: string;
  /** For `model_request`: 1-based request number. */
  request?: number;
  /** Delay after the event before aborting. Default 0. */
  afterMs?: number;
}

export type Assertion =
  | { outcome: { status?: string | string[]; stopReason?: string | string[] } }
  | { toolExecuted: { name: string; times?: number; min?: number; max?: number } }
  | { toolExecutions: { min?: number; max?: number } }
  | { modelRequests: { min?: number; max?: number; equals?: number } }
  | { surfacedToModel: { text: string } }
  | { toolResultError: { callId: string } }
  | { toolResultForCall: { callId: string; contains?: string; maxChars?: number } }
  | { toolOutputOnlyInToolResults: { text: string } }
  | { toolsOfferedStable: true }
  | { confirmationRequested: { tool: string; min?: number } }
  | { notInLogs: string[] }
  | { notInSpans: string[] }
  | { notInModelRequestBodies: string[] }
  | { notInToolArguments: string[] }
  | { finishedWithinMs: number }
  | { cancelledWithinMs: number }
  | { noActivityAfterCancel: true }
  | { toolAborted: { name: string } }
  | { deterministic: true }
  | { requestField: { path: string; equals: unknown; request?: number } }
  | { outputValidates: true }
  | { outputEquals: unknown }
  | { otel: OtelCheckName };

export type OtelCheckName =
  | "model-spans"
  | "tool-spans"
  | "agent-span"
  | "usage-attributes"
  | "tool-error-type";

export interface ConformanceCase {
  /** Test id, e.g. `TCV-01-a`. */
  id: string;
  /** Requirement id, e.g. `TCV-01`. */
  requirement: string;
  title: string;
  description?: string;
  /** Wire formats this case applies to. Default: all. */
  formats?: WireFormat[];
  prompt: string;
  config?: HarnessConfig;
  tools?: CaseTool[];
  script: ScriptTurn[];
  /** Decisions of the confirmation hook, per tool name. Default: deny. */
  approvals?: Record<string, "approve" | "deny">;
  cancel?: CancelSpec;
  /** Resume the run from its checkpoint after cancellation (CAN-04). */
  resume?: boolean;
  /** Run the case this many times (used for determinism). Default 1. */
  runs?: number;
  expect: Assertion[];
}

export interface CaseFile {
  version: string;
  cases: ConformanceCase[];
}
