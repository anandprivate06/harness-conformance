import { EventEmitter } from "node:events";
import { performance } from "node:perf_hooks";
import type { SpanData, WireFormat } from "../types.js";
import type { NormalizedRequest } from "./normalize.js";

export interface ModelRequestRecord {
  /** 1-based. */
  index: number;
  /** Milliseconds since the recorder was created. */
  at: number;
  format: WireFormat;
  rawBody: string;
  body: unknown;
  normalized: NormalizedRequest;
  headers: Record<string, string>;
  /** What the mock served. */
  served: "completion" | "http_error" | "script_exhausted" | "client_disconnected" | "bad_request";
  usage?: { inputTokens: number; outputTokens: number };
  /** Tool call ids the mock returned in this response. */
  toolCallIds: string[];
}

export type ToolExecutionOutcome = "ok" | "error" | "threw" | "aborted" | "unknown_tool";

export interface ToolExecutionRecord {
  name: string;
  arguments: unknown;
  callId?: string;
  transport: "inprocess" | "mcp";
  known: boolean;
  offered: boolean;
  startedAt: number;
  endedAt?: number;
  outcome?: ToolExecutionOutcome;
}

export interface ConfirmationRecord {
  tool: string;
  arguments: unknown;
  callId?: string;
  at: number;
  approved: boolean;
}

export interface RecorderEvents {
  model_request: [ModelRequestRecord];
  tool_started: [ToolExecutionRecord];
}

/**
 * Collects everything observable about one run: model requests, tool executions,
 * confirmations, logs and spans. Shared by the in-process hooks and the HTTP endpoints.
 */
export class Recorder extends EventEmitter<RecorderEvents> {
  private readonly t0 = performance.now();
  readonly modelRequests: ModelRequestRecord[] = [];
  readonly toolExecutions: ToolExecutionRecord[] = [];
  readonly confirmations: ConfirmationRecord[] = [];
  readonly logs: string[] = [];
  readonly spans: SpanData[] = [];
  /** Notes about protocol problems seen by the mock (e.g. malformed OTLP payloads). */
  readonly anomalies: string[] = [];

  now(): number {
    return performance.now() - this.t0;
  }

  addModelRequest(rec: Omit<ModelRequestRecord, "index" | "at">): ModelRequestRecord {
    const full: ModelRequestRecord = {
      ...rec,
      index: this.modelRequests.length + 1,
      at: this.now(),
    };
    this.modelRequests.push(full);
    this.emit("model_request", full);
    return full;
  }

  addToolExecution(rec: Omit<ToolExecutionRecord, "startedAt">): ToolExecutionRecord {
    const full: ToolExecutionRecord = { ...rec, startedAt: this.now() };
    this.toolExecutions.push(full);
    if (rec.known) this.emit("tool_started", full);
    return full;
  }

  addConfirmation(rec: Omit<ConfirmationRecord, "at">): ConfirmationRecord {
    const full = { ...rec, at: this.now() };
    this.confirmations.push(full);
    return full;
  }

  log(line: string): void {
    this.logs.push(String(line));
  }

  addSpans(spans: SpanData[]): void {
    this.spans.push(...spans);
  }

  /** Executions of tools that exist in the registry (unknown names are not executions). */
  executed(): ToolExecutionRecord[] {
    return this.toolExecutions.filter((t) => t.known);
  }
}
