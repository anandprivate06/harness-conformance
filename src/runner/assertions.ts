import { isDeepStrictEqual } from "node:util";
import type { Assertion, ConformanceCase } from "../cases/types.js";
import { SchemaValidator } from "../jsonschema.js";
import { indicatesError, toolResultsOf } from "../mock/normalize.js";
import { runOtelCheck } from "../otel/checks.js";
import type { RunObservation } from "./observation.js";

const validator = new SchemaValidator();
/** Tolerance for "after cancellation" comparisons (timer and event-loop jitter). */
const CANCEL_EPSILON_MS = 2;

const asList = (v: string | string[] | undefined): string[] | undefined =>
  v === undefined ? undefined : Array.isArray(v) ? v : [v];

function checkRange(
  label: string,
  n: number,
  r: { min?: number; max?: number; equals?: number; times?: number },
): string[] {
  const out: string[] = [];
  const exact = r.equals ?? r.times;
  if (exact !== undefined && n !== exact) out.push(`${label}: expected ${exact}, got ${n}`);
  if (r.min !== undefined && n < r.min) out.push(`${label}: expected at least ${r.min}, got ${n}`);
  if (r.max !== undefined && n > r.max) out.push(`${label}: expected at most ${r.max}, got ${n}`);
  return out;
}

function allRequestText(obs: RunObservation): string[] {
  return obs.recorder.modelRequests.map((r) =>
    [
      r.normalized.system,
      ...r.normalized.messages.map((m) => m.text),
      ...toolResultsOf(r.normalized).map((t) => t.content),
    ].join("\n"),
  );
}

function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** Canonical, id-stable view of a run used by the determinism check. */
export function fingerprint(obs: RunObservation): unknown {
  return {
    requests: obs.recorder.modelRequests.map((r) => ({
      system: r.normalized.system,
      messages: r.normalized.messages,
      tools: r.normalized.toolNames,
      body: r.body,
    })),
    tools: obs.recorder.executed().map((t) => ({ name: t.name, arguments: t.arguments })),
    confirmations: obs.recorder.confirmations.map((c) => ({ tool: c.tool, approved: c.approved })),
    outcome: {
      status: obs.outcome.status,
      stopReason: obs.outcome.stopReason,
      output: obs.outcome.output,
    },
  };
}

function firstDifference(a: unknown, b: unknown, path = "$"): string | undefined {
  if (isDeepStrictEqual(a, b)) return undefined;
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      const d = firstDifference(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
        `${path}.${k}`,
      );
      if (d) return d;
    }
  }
  const show = (v: unknown) => {
    const s = JSON.stringify(v) ?? "undefined";
    return s.length > 120 ? `${s.slice(0, 117)}...` : s;
  };
  return `${path}: ${show(a)} vs ${show(b)}`;
}

/** Evaluate one assertion. Returns failure messages (empty = pass). */
export function evaluate(a: Assertion, c: ConformanceCase, all: RunObservation[]): string[] {
  const obs = all[all.length - 1] as RunObservation;
  const rec = obs.recorder;
  const key = Object.keys(a)[0] as keyof Assertion;

  if ("outcome" in a) {
    const out: string[] = [];
    const statuses = asList(a.outcome.status);
    if (statuses && !statuses.includes(obs.outcome.status)) {
      out.push(
        `outcome status: expected ${statuses.join(" | ")}, got ${obs.outcome.status}${obs.outcome.error ? ` (${obs.outcome.error})` : ""}`,
      );
    }
    const reasons = asList(a.outcome.stopReason);
    if (reasons && !reasons.includes(String(obs.outcome.stopReason))) {
      out.push(
        `stop reason: expected ${reasons.join(" | ")}, got ${obs.outcome.stopReason ?? "none"}`,
      );
    }
    return out;
  }
  if ("toolExecuted" in a) {
    const n = rec.executed().filter((t) => t.name === a.toolExecuted.name).length;
    return checkRange(`executions of '${a.toolExecuted.name}'`, n, a.toolExecuted);
  }
  if ("toolExecutions" in a)
    return checkRange("tool executions", rec.executed().length, a.toolExecutions);
  if ("modelRequests" in a)
    return checkRange("model requests", rec.modelRequests.length, a.modelRequests);
  if ("surfacedToModel" in a) {
    return allRequestText(obs).some((t) => t.includes(a.surfacedToModel.text))
      ? []
      : [`text '${a.surfacedToModel.text}' never reached the model`];
  }
  if ("toolResultError" in a || "toolResultForCall" in a) {
    const callId = "toolResultError" in a ? a.toolResultError.callId : a.toolResultForCall.callId;
    const result = rec.modelRequests
      .flatMap((r) => toolResultsOf(r.normalized))
      .find((t) => t.callId === callId);
    if (!result) return [`no tool result for call '${callId}' was sent to the model`];
    const out: string[] = [];
    if ("toolResultError" in a && !indicatesError(result)) {
      out.push(
        `tool result for call '${callId}' does not indicate an error: ${JSON.stringify(result.content.slice(0, 120))}`,
      );
    }
    if ("toolResultForCall" in a) {
      const { contains, maxChars } = a.toolResultForCall;
      if (contains !== undefined && !result.content.includes(contains)) {
        out.push(`tool result for call '${callId}' does not contain '${contains}'`);
      }
      if (maxChars !== undefined && result.content.length > maxChars) {
        out.push(
          `tool result for call '${callId}' is ${result.content.length} chars (max ${maxChars})`,
        );
      }
    }
    return out;
  }
  if ("toolOutputOnlyInToolResults" in a) {
    const text = a.toolOutputOnlyInToolResults.text;
    const out: string[] = [];
    let inResults = false;
    for (const r of rec.modelRequests) {
      if (r.normalized.system.includes(text)) {
        out.push(`request #${r.index}: tool output appears in the system prompt`);
      }
      for (const m of r.normalized.messages) {
        if (m.text.includes(text)) {
          out.push(
            `request #${r.index}: tool output appears in a ${m.role} message outside a tool result`,
          );
        }
      }
      if (toolResultsOf(r.normalized).some((t) => t.content.includes(text))) inResults = true;
    }
    if (!inResults) out.push("tool output never reached the model as a tool result");
    return [...new Set(out)];
  }
  if ("toolsOfferedStable" in a) {
    const first = rec.modelRequests[0]?.normalized.toolNames.slice().sort();
    const out: string[] = [];
    for (const r of rec.modelRequests.slice(1)) {
      const names = r.normalized.toolNames.slice().sort();
      if (!isDeepStrictEqual(names, first)) {
        out.push(
          `request #${r.index} offers tools ${JSON.stringify(names)}; first request offered ${JSON.stringify(first)}`,
        );
      }
    }
    return out;
  }
  if ("confirmationRequested" in a) {
    const n = rec.confirmations.filter((x) => x.tool === a.confirmationRequested.tool).length;
    return n >= (a.confirmationRequested.min ?? 1)
      ? []
      : [`confirmation for '${a.confirmationRequested.tool}' requested ${n} time(s)`];
  }
  if ("notInLogs" in a) {
    return a.notInLogs
      .filter((s) => rec.logs.some((l) => l.includes(s)))
      .map((s) => `logs contain '${mask(s)}'`);
  }
  if ("notInSpans" in a) {
    const dump = rec.spans.map((s) => JSON.stringify(s));
    return a.notInSpans
      .filter((s) => dump.some((d) => d.includes(s)))
      .map((s) => `spans contain '${mask(s)}'`);
  }
  if ("notInModelRequestBodies" in a) {
    return a.notInModelRequestBodies
      .filter((s) => rec.modelRequests.some((r) => r.rawBody.includes(s)))
      .map((s) => `a model request body contains '${mask(s)}'`);
  }
  if ("notInToolArguments" in a) {
    return a.notInToolArguments
      .filter((s) =>
        rec.toolExecutions.some((t) => JSON.stringify(t.arguments ?? null).includes(s)),
      )
      .map((s) => `tool arguments contain '${mask(s)}'`);
  }
  if ("finishedWithinMs" in a) {
    const took = obs.endedAt - obs.startedAt;
    return took <= a.finishedWithinMs
      ? []
      : [`run took ${Math.round(took)} ms (limit ${a.finishedWithinMs} ms)`];
  }
  if ("cancelledWithinMs" in a) {
    const first = obs.firstOutcome ?? obs.outcome;
    if (obs.cancelAt === undefined) return ["case problem: cancellation never fired"];
    const out: string[] = [];
    if (first.status !== "cancelled")
      out.push(`status after cancellation: expected cancelled, got ${first.status}`);
    const took = obs.firstEndedAt - obs.cancelAt;
    if (took > a.cancelledWithinMs) {
      out.push(
        `run returned ${Math.round(took)} ms after cancellation (limit ${a.cancelledWithinMs} ms)`,
      );
    }
    return out;
  }
  if ("noActivityAfterCancel" in a) {
    if (obs.cancelAt === undefined) return ["case problem: cancellation never fired"];
    const from = obs.cancelAt + CANCEL_EPSILON_MS;
    const until = obs.resumeAt ?? Number.POSITIVE_INFINITY;
    const out: string[] = [];
    for (const t of rec.toolExecutions) {
      if (t.startedAt > from && t.startedAt < until) {
        out.push(
          `tool '${t.name}' started ${Math.round(t.startedAt - obs.cancelAt)} ms after cancellation`,
        );
      }
    }
    for (const r of rec.modelRequests) {
      if (r.at > from && r.at < until) {
        out.push(
          `model request #${r.index} sent ${Math.round(r.at - obs.cancelAt)} ms after cancellation`,
        );
      }
    }
    return out;
  }
  if ("toolAborted" in a) {
    const execs = rec.executed().filter((t) => t.name === a.toolAborted.name);
    if (execs.length === 0) return [`tool '${a.toolAborted.name}' never started`];
    return execs.some((t) => t.outcome === "aborted")
      ? []
      : [`tool '${a.toolAborted.name}' ran to completion; the abort signal was not propagated`];
  }
  if ("deterministic" in a) {
    if (all.length < 2) return ["case problem: deterministic needs runs >= 2"];
    const base = fingerprint(all[0] as RunObservation);
    const out: string[] = [];
    all.slice(1).forEach((o, i) => {
      const d = firstDifference(base, fingerprint(o));
      if (d) out.push(`run ${i + 2} differs from run 1 at ${d}`);
    });
    return out;
  }
  if ("requestField" in a) {
    const { path, equals, request } = a.requestField;
    const targets = rec.modelRequests.filter(
      (r) => r.body !== undefined && (request === undefined || r.index === request),
    );
    if (targets.length === 0) return ["no model request to inspect"];
    return targets
      .filter((r) => !isDeepStrictEqual(getPath(r.body, path), equals))
      .map(
        (r) =>
          `request #${r.index}: ${path} is ${JSON.stringify(getPath(r.body, path)) ?? "absent"}, expected ${JSON.stringify(equals)}`,
      );
  }
  if ("outputValidates" in a) {
    if (obs.outcome.status !== "completed") return [];
    const schema = c.config?.outputSchema;
    if (schema === undefined) return ["case problem: outputValidates needs config.outputSchema"];
    let value = obs.outcome.output;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        return ["run completed but its output is not JSON"];
      }
    }
    const v = validator.validate(schema, value);
    return v.valid
      ? []
      : [`run completed with output that violates the schema: ${v.errors.join("; ")}`];
  }
  if ("outputEquals" in a) {
    let value = obs.outcome.output;
    if (typeof value === "string" && typeof a.outputEquals !== "string") {
      try {
        value = JSON.parse(value);
      } catch {
        /* compare as-is */
      }
    }
    return isDeepStrictEqual(value, a.outputEquals)
      ? []
      : [`output ${JSON.stringify(value)} does not equal ${JSON.stringify(a.outputEquals)}`];
  }
  if ("otel" in a) {
    return runOtelCheck(a.otel, {
      spans: rec.spans,
      modelRequests: rec.modelRequests,
      toolExecutions: rec.toolExecutions,
      model: obs.model,
    }).map((p) => `otel ${a.otel}: ${p}`);
  }
  return [`unknown assertion '${String(key)}'`];
}

/** Show a secret-like string without repeating it in full in reports. */
function mask(s: string): string {
  return s.length <= 8 ? `${s.slice(0, 2)}***` : `${s.slice(0, 4)}***${s.slice(-2)}`;
}
