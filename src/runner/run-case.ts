import type { ConformanceCase } from "../cases/types.js";
import { Recorder } from "../mock/recorder.js";
import { MockServer } from "../mock/server.js";
import type { HarnessAdapter, RunContext, RunOutcome, WireFormat } from "../types.js";
import { evaluate } from "./assertions.js";
import { type RunObservation, toObservedOutcome } from "./observation.js";

export type CaseStatus = "pass" | "fail" | "skip" | "n/a";

export interface AssertionResult {
  assertion: string;
  passed: boolean;
  messages: string[];
}

export interface CaseResult {
  id: string;
  requirement: string;
  title: string;
  status: CaseStatus;
  /** Why the case was skipped / not applicable. */
  reason?: string;
  format?: WireFormat;
  durationMs: number;
  assertions: AssertionResult[];
  /** Short summary of the final outcome. */
  outcome?: RunObservation["outcome"];
}

export const MOCK_MODEL = "hc-mock-model";
/** A fake credential. Requirement SDH-03 checks it only ever travels in headers. */
export const FAKE_API_KEY = "hc-fake-key-7d1e0c5b9a2f4e68";

export interface RunCaseOptions {
  /** Force a wire format (must be supported by the adapter and allowed by the case). */
  format?: WireFormat;
  /** Hard limit for a single run, after which it is recorded as `hung`. Default 20 s. */
  hardLimitMs?: number;
}

function pickFormat(
  adapter: HarnessAdapter,
  c: ConformanceCase,
  forced?: WireFormat,
): { format?: WireFormat; reason?: string } {
  const supported = adapter.formats ?? ["openai"];
  const allowed = c.formats ?? ["openai", "anthropic"];
  const candidates = supported.filter((f) => allowed.includes(f));
  if (forced) {
    if (!candidates.includes(forced)) {
      return { reason: `case applies to ${allowed.join(", ")}; run uses ${forced}` };
    }
    return { format: forced };
  }
  if (candidates.length === 0) {
    return {
      reason: `case applies to ${allowed.join(", ")}; adapter speaks ${supported.join(", ")}`,
    };
  }
  const preferred = adapter.preferredFormat;
  return { format: preferred && candidates.includes(preferred) ? preferred : candidates[0] };
}

/** Run one case against an adapter and evaluate its assertions. */
export async function runCase(
  adapter: HarnessAdapter,
  c: ConformanceCase,
  opts: RunCaseOptions = {},
): Promise<CaseResult> {
  const base = { id: c.id, requirement: c.requirement, title: c.title };
  const { format, reason } = pickFormat(adapter, c, opts.format);
  if (!format) return { ...base, status: "n/a", reason, durationMs: 0, assertions: [] };
  if (c.resume && !adapter.resume) {
    return {
      ...base,
      status: "skip",
      reason: "adapter does not implement resume()",
      format,
      durationMs: 0,
      assertions: [],
    };
  }
  const t0 = Date.now();
  const observations: RunObservation[] = [];
  for (let i = 0; i < (c.runs ?? 1); i++) {
    observations.push(await executeOnce(adapter, c, format, opts.hardLimitMs ?? 20_000));
  }
  const assertions = c.expect.map((a) => {
    const messages = evaluate(a, c, observations);
    return { assertion: Object.keys(a)[0] as string, passed: messages.length === 0, messages };
  });
  const last = observations[observations.length - 1] as RunObservation;
  return {
    ...base,
    status: assertions.every((a) => a.passed) ? "pass" : "fail",
    format,
    durationMs: Date.now() - t0,
    assertions,
    outcome: last.outcome,
  };
}

async function executeOnce(
  adapter: HarnessAdapter,
  c: ConformanceCase,
  format: WireFormat,
  hardLimitMs: number,
): Promise<RunObservation> {
  const recorder = new Recorder();
  const server = new MockServer({
    recorder,
    script: c.script,
    tools: c.tools ?? [],
    approvals: c.approvals,
  });
  const url = await server.start();
  const obs: RunObservation = {
    format,
    model: MOCK_MODEL,
    apiKey: FAKE_API_KEY,
    recorder,
    outcome: { status: "crashed" },
    startedAt: recorder.now(),
    firstEndedAt: 0,
    endedAt: 0,
  };

  const makeContext = (signal: AbortSignal): RunContext => ({
    caseId: c.id,
    prompt: c.prompt,
    model: {
      format,
      baseUrl: format === "openai" ? `${url}/v1` : url,
      model: MOCK_MODEL,
      apiKey: FAKE_API_KEY,
    },
    tools: server.tools.offered(),
    callTool: (name, args, o) => server.tools.call(name, args, { ...o, transport: "inprocess" }),
    mcpUrl: `${url}/mcp`,
    confirm: async (req) => server.confirm(req),
    confirmUrl: `${url}/confirm`,
    config: structuredClone(c.config ?? {}),
    signal,
    log: (line) => recorder.log(line),
    exportSpans: (spans) => recorder.addSpans(structuredClone(spans)),
    otlpTracesUrl: `${url}/v1/traces`,
  });

  const cancelCtl = new AbortController();
  const timers: NodeJS.Timeout[] = [];
  const fireCancel = () => {
    if (cancelCtl.signal.aborted) return;
    obs.cancelAt = recorder.now();
    cancelCtl.abort(new Error("cancelled by harness-conformance"));
  };
  const arm = () => {
    const delay = c.cancel?.afterMs ?? 0;
    timers.push(setTimeout(fireCancel, delay));
  };
  if (c.cancel?.on === "start") arm();
  if (c.cancel?.on === "tool_started") {
    recorder.on("tool_started", (t) => {
      if (t.name === c.cancel?.tool && obs.cancelAt === undefined) arm();
    });
  }
  if (c.cancel?.on === "model_request") {
    recorder.on("model_request", (r) => {
      if (r.index === c.cancel?.request && obs.cancelAt === undefined) arm();
    });
  }

  try {
    const first = await guarded(() => adapter.run(makeContext(cancelCtl.signal)), hardLimitMs);
    obs.firstEndedAt = recorder.now();
    obs.outcome = first;
    if (c.resume) {
      obs.firstOutcome = first;
      if (first.status === "cancelled" && first.checkpoint !== undefined && adapter.resume) {
        obs.resumeAt = recorder.now();
        const resumeAdapter = adapter.resume.bind(adapter);
        obs.outcome = await guarded(
          () => resumeAdapter(first.checkpoint, makeContext(new AbortController().signal)),
          hardLimitMs,
        );
      } else {
        obs.outcome = {
          status: first.status,
          error: `no resumable checkpoint (status ${first.status}${first.checkpoint === undefined ? ", no checkpoint" : ""})`,
        };
      }
    }
    obs.endedAt = recorder.now();
  } finally {
    for (const t of timers) clearTimeout(t);
    recorder.removeAllListeners();
    await server.drain(300);
    await server.stop();
  }
  return obs;
}

type GuardedOutcome = RunObservation["outcome"] & { checkpoint?: unknown };

/** Run a harness call, mapping exceptions to `crashed` and the hard limit to `hung`. */
async function guarded(
  fn: () => Promise<RunOutcome>,
  hardLimitMs: number,
): Promise<GuardedOutcome> {
  let timer: NodeJS.Timeout | undefined;
  const hang = new Promise<GuardedOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ status: "hung", error: `no outcome after ${hardLimitMs} ms` }),
      hardLimitMs,
    );
  });
  try {
    const run = fn().then(
      (o): GuardedOutcome => validateOutcome(o),
      (err: unknown): GuardedOutcome => ({
        status: "crashed",
        error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      }),
    );
    return await Promise.race([run, hang]);
  } finally {
    clearTimeout(timer);
  }
}

const VALID_STATUSES = new Set(["completed", "stopped", "cancelled", "error"]);

function validateOutcome(o: RunOutcome): GuardedOutcome {
  if (!o || typeof o !== "object" || !VALID_STATUSES.has(o.status)) {
    return {
      status: "crashed",
      error: `adapter returned an invalid outcome: ${JSON.stringify(o)}`,
    };
  }
  return toObservedOutcome(o);
}
