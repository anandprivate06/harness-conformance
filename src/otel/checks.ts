import type { OtelCheckName } from "../cases/types.js";
import type { ModelRequestRecord, ToolExecutionRecord } from "../mock/recorder.js";
import type { SpanData } from "../types.js";

/**
 * Checks against the OpenTelemetry GenAI semantic conventions (status: Development).
 * Attribute names as published in open-telemetry/semantic-conventions-genai, checked 2026-12-01.
 * See docs/standards.md.
 */
export const INFERENCE_OPERATIONS = ["chat", "text_completion", "generate_content"] as const;

export interface OtelInput {
  spans: SpanData[];
  modelRequests: ModelRequestRecord[];
  toolExecutions: ToolExecutionRecord[];
  /** Model id the harness was configured with. */
  model: string;
}

const op = (s: SpanData) => s.attributes["gen_ai.operation.name"];
const nonEmptyString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

export function inferenceSpans(spans: SpanData[]): SpanData[] {
  return spans.filter((s) => (INFERENCE_OPERATIONS as readonly unknown[]).includes(op(s)));
}

export function toolSpans(spans: SpanData[]): SpanData[] {
  return spans.filter((s) => op(s) === "execute_tool");
}

/** Model requests the harness actually got an answer for (excludes disconnects). */
function answeredRequests(reqs: ModelRequestRecord[]): ModelRequestRecord[] {
  return reqs.filter((r) => r.served === "completion");
}

function checkModelSpans(input: OtelInput): string[] {
  const problems: string[] = [];
  const spans = inferenceSpans(input.spans);
  const expected = answeredRequests(input.modelRequests).length;
  if (spans.length !== expected) {
    problems.push(
      `expected ${expected} inference span(s) (gen_ai.operation.name in ${INFERENCE_OPERATIONS.join("|")}), found ${spans.length}`,
    );
  }
  spans.forEach((s, i) => {
    if (!nonEmptyString(s.attributes["gen_ai.provider.name"])) {
      problems.push(`inference span #${i + 1} '${s.name}' lacks required gen_ai.provider.name`);
    }
    if (s.attributes["gen_ai.request.model"] !== input.model) {
      problems.push(
        `inference span #${i + 1} '${s.name}' gen_ai.request.model is ${JSON.stringify(s.attributes["gen_ai.request.model"])}, expected '${input.model}'`,
      );
    }
  });
  return problems;
}

function checkToolSpans(input: OtelInput): string[] {
  const problems: string[] = [];
  const spans = toolSpans(input.spans);
  const executed = input.toolExecutions.filter((t) => t.known);
  if (spans.length !== executed.length) {
    problems.push(`expected ${executed.length} execute_tool span(s), found ${spans.length}`);
  }
  const spanNames = spans.map((s) => String(s.attributes["gen_ai.tool.name"] ?? "")).sort();
  const execNames = executed.map((t) => t.name).sort();
  if (JSON.stringify(spanNames) !== JSON.stringify(execNames)) {
    problems.push(
      `gen_ai.tool.name values ${JSON.stringify(spanNames)} do not match executed tools ${JSON.stringify(execNames)}`,
    );
  }
  const scriptedIds = new Set(input.modelRequests.flatMap((r) => r.toolCallIds));
  spans.forEach((s, i) => {
    const id = s.attributes["gen_ai.tool.call.id"];
    // Conditionally Required: the mock model always supplies call ids.
    if (!nonEmptyString(id)) {
      problems.push(
        `execute_tool span #${i + 1} lacks gen_ai.tool.call.id (the model supplied one)`,
      );
    } else if (!scriptedIds.has(id)) {
      problems.push(
        `execute_tool span #${i + 1} has gen_ai.tool.call.id '${id}' that the model never issued`,
      );
    }
  });
  return problems;
}

function checkAgentSpan(input: OtelInput): string[] {
  const agents = input.spans.filter((s) => op(s) === "invoke_agent");
  if (agents.length === 0) return ["no span with gen_ai.operation.name = invoke_agent"];
  const byId = new Map(input.spans.map((s) => [s.spanId, s]));
  const agentIds = new Set(agents.map((a) => a.spanId));
  const problems: string[] = [];
  for (const s of [...inferenceSpans(input.spans), ...toolSpans(input.spans)]) {
    let cur: SpanData | undefined = s;
    let found = false;
    for (let depth = 0; cur?.parentSpanId && depth < 64; depth++) {
      if (agentIds.has(cur.parentSpanId)) {
        found = true;
        break;
      }
      cur = byId.get(cur.parentSpanId);
    }
    if (!found) problems.push(`span '${s.name}' is not a descendant of an invoke_agent span`);
    else if (!agents.some((a) => a.traceId === s.traceId)) {
      problems.push(`span '${s.name}' is not in the invoke_agent span's trace`);
    }
  }
  return problems;
}

function checkUsage(input: OtelInput): string[] {
  const problems: string[] = [];
  const spans = inferenceSpans(input.spans);
  if (spans.length === 0) return ["no inference spans"];
  let inSum = 0;
  let outSum = 0;
  spans.forEach((s, i) => {
    const inTok = s.attributes["gen_ai.usage.input_tokens"];
    const outTok = s.attributes["gen_ai.usage.output_tokens"];
    if (!isInt(inTok) || !isInt(outTok)) {
      problems.push(
        `inference span #${i + 1} lacks integer gen_ai.usage.input_tokens/output_tokens`,
      );
    } else {
      inSum += inTok;
      outSum += outTok;
    }
    const fr = s.attributes["gen_ai.response.finish_reasons"];
    if (!Array.isArray(fr) || fr.length === 0 || !fr.every(nonEmptyString)) {
      problems.push(`inference span #${i + 1} lacks gen_ai.response.finish_reasons (string[])`);
    }
  });
  if (problems.length === 0) {
    const served = answeredRequests(input.modelRequests);
    const expIn = served.reduce((a, r) => a + (r.usage?.inputTokens ?? 0), 0);
    const expOut = served.reduce((a, r) => a + (r.usage?.outputTokens ?? 0), 0);
    if (inSum !== expIn || outSum !== expOut) {
      problems.push(
        `token usage on spans (in=${inSum}, out=${outSum}) does not match what the model reported (in=${expIn}, out=${expOut})`,
      );
    }
  }
  return problems;
}

function checkToolErrorType(input: OtelInput): string[] {
  const failed = input.toolExecutions.filter((t) => t.outcome === "error" || t.outcome === "threw");
  if (failed.length === 0) return ["case problem: no tool execution failed"];
  const spans = toolSpans(input.spans);
  const problems: string[] = [];
  for (const exec of failed) {
    const span =
      spans.find((s) => exec.callId && s.attributes["gen_ai.tool.call.id"] === exec.callId) ??
      spans.find((s) => s.attributes["gen_ai.tool.name"] === exec.name);
    if (!span) {
      problems.push(`no execute_tool span for failed tool '${exec.name}'`);
      continue;
    }
    if (!nonEmptyString(span.attributes["error.type"])) {
      problems.push(`execute_tool span for failed tool '${exec.name}' lacks error.type`);
    }
  }
  return problems;
}

const CHECKS: Record<OtelCheckName, (i: OtelInput) => string[]> = {
  "model-spans": checkModelSpans,
  "tool-spans": checkToolSpans,
  "agent-span": checkAgentSpan,
  "usage-attributes": checkUsage,
  "tool-error-type": checkToolErrorType,
};

/** Run a named check. Returns a list of problems (empty = pass). */
export function runOtelCheck(name: OtelCheckName, input: OtelInput): string[] {
  return CHECKS[name](input);
}
