import { describe, expect, it } from "vitest";
import { normalizeRequest } from "../src/mock/normalize.js";
import type { ModelRequestRecord, ToolExecutionRecord } from "../src/mock/recorder.js";
import { type OtelInput, runOtelCheck } from "../src/otel/checks.js";
import {
  decodeValue,
  encodeValue,
  fromOtlpJson,
  OtlpDecodeError,
  toOtlpJson,
} from "../src/otel/otlp.js";
import type { SpanData } from "../src/types.js";

const T = "1".repeat(32);
const span = (id: string, attrs: Record<string, unknown>, parent?: string): SpanData => ({
  traceId: T,
  spanId: id.padStart(16, "0"),
  parentSpanId: parent?.padStart(16, "0"),
  name: String(attrs["gen_ai.operation.name"] ?? "span"),
  attributes: attrs,
});

const req = (
  index: number,
  usage = { inputTokens: 10, outputTokens: 5 },
  toolCallIds: string[] = [],
): ModelRequestRecord => ({
  index,
  at: index,
  format: "openai",
  rawBody: "{}",
  body: {},
  normalized: normalizeRequest("openai", {}),
  headers: {},
  served: "completion",
  usage,
  toolCallIds,
});

const exec = (
  name: string,
  callId: string,
  outcome: ToolExecutionRecord["outcome"] = "ok",
): ToolExecutionRecord => ({
  name,
  arguments: {},
  callId,
  transport: "inprocess",
  known: true,
  offered: true,
  startedAt: 0,
  outcome,
});

function input(spans: SpanData[], extra: Partial<OtelInput> = {}): OtelInput {
  return {
    spans,
    modelRequests: [req(1, undefined, ["c1"]), req(2)],
    toolExecutions: [exec("get_weather", "c1")],
    model: "m",
    ...extra,
  };
}

const chat = (id: string, parent = "a", extra: Record<string, unknown> = {}) =>
  span(
    id,
    {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "openai",
      "gen_ai.request.model": "m",
      ...extra,
    },
    parent,
  );
const tool = (id: string, callId = "c1", extra: Record<string, unknown> = {}) =>
  span(
    id,
    {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "get_weather",
      "gen_ai.tool.call.id": callId,
      ...extra,
    },
    "a",
  );
const agent = span("a", { "gen_ai.operation.name": "invoke_agent" });

describe("OTLP JSON", () => {
  it("round-trips attribute values", () => {
    for (const v of ["s", true, 3, 1.5, ["a", "b"], { k: 1 }]) {
      expect(decodeValue(encodeValue(v))).toEqual(v);
    }
    const spans = [chat("2"), agent];
    const back = fromOtlpJson(JSON.parse(JSON.stringify(toOtlpJson(spans))));
    expect(back.map((s) => s.attributes)).toEqual(spans.map((s) => s.attributes));
    expect(back[0]?.parentSpanId).toBe("a".padStart(16, "0"));
  });

  it("rejects structurally invalid exports", () => {
    expect(() => fromOtlpJson({})).toThrow(OtlpDecodeError);
    expect(() =>
      fromOtlpJson({ resourceSpans: [{ scopeSpans: [{ spans: [{ name: 1 }] }] }] }),
    ).toThrow(OtlpDecodeError);
    expect(fromOtlpJson({ resourceSpans: [{}] })).toEqual([]);
  });
});

describe("GenAI checks", () => {
  it("model-spans: passes with one span per answered request", () => {
    expect(runOtelCheck("model-spans", input([chat("2"), chat("3")]))).toEqual([]);
  });

  it("model-spans: reports missing provider, wrong model and wrong count", () => {
    const problems = runOtelCheck(
      "model-spans",
      input([span("2", { "gen_ai.operation.name": "chat", "gen_ai.request.model": "other" })]),
    );
    expect(problems.join("\n")).toMatch(/expected 2 inference span/);
    expect(problems.join("\n")).toMatch(/lacks required gen_ai.provider.name/);
    expect(problems.join("\n")).toMatch(/gen_ai.request.model is "other"/);
  });

  it("tool-spans: requires matching names and real call ids", () => {
    expect(runOtelCheck("tool-spans", input([tool("4")]))).toEqual([]);
    expect(runOtelCheck("tool-spans", input([tool("4", "zzz")])).join()).toMatch(/never issued/);
    expect(runOtelCheck("tool-spans", input([])).join()).toMatch(/expected 1 execute_tool/);
  });

  it("agent-span: requires an invoke_agent ancestor", () => {
    expect(runOtelCheck("agent-span", input([agent, chat("2"), tool("4")]))).toEqual([]);
    expect(runOtelCheck("agent-span", input([agent, chat("2", "f")])).join()).toMatch(
      /not a descendant/,
    );
    expect(runOtelCheck("agent-span", input([chat("2")])).join()).toMatch(/no span with/);
  });

  it("usage-attributes: sums must match the model's reported usage", () => {
    const ok = [
      chat("2", "a", {
        "gen_ai.usage.input_tokens": 10,
        "gen_ai.usage.output_tokens": 5,
        "gen_ai.response.finish_reasons": ["tool_calls"],
      }),
      chat("3", "a", {
        "gen_ai.usage.input_tokens": 10,
        "gen_ai.usage.output_tokens": 5,
        "gen_ai.response.finish_reasons": ["stop"],
      }),
    ];
    expect(runOtelCheck("usage-attributes", input(ok))).toEqual([]);
    const wrong = structuredClone(ok);
    wrong[1]!.attributes["gen_ai.usage.output_tokens"] = 6;
    expect(runOtelCheck("usage-attributes", input(wrong)).join()).toMatch(/does not match/);
    expect(runOtelCheck("usage-attributes", input([chat("2")])).join()).toMatch(/lacks integer/);
  });

  it("tool-error-type: failed executions need error.type", () => {
    const failed = { toolExecutions: [exec("get_weather", "c1", "error")] };
    expect(
      runOtelCheck(
        "tool-error-type",
        input([tool("4", "c1", { "error.type": "tool_error" })], failed),
      ),
    ).toEqual([]);
    expect(runOtelCheck("tool-error-type", input([tool("4")], failed)).join()).toMatch(
      /lacks error.type/,
    );
    expect(runOtelCheck("tool-error-type", input([tool("4")])).join()).toMatch(/case problem/);
  });
});
