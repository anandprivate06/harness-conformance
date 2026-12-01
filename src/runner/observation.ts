import type { ConformanceCase } from "../cases/types.js";
import type { Recorder } from "../mock/recorder.js";
import type { RunOutcome, RunStatus, WireFormat } from "../types.js";

/** What the runner saw in one execution of a case. */
export interface RunObservation {
  format: WireFormat;
  model: string;
  apiKey: string;
  recorder: Recorder;
  /** Final outcome (after resume, if any). `crashed` = run() threw; `hung` = hard limit hit. */
  outcome: { status: RunStatus | "hung"; stopReason?: string; output?: unknown; error?: string };
  /** Outcome of the first segment when the case resumes. */
  firstOutcome?: RunObservation["outcome"] & { checkpoint?: unknown };
  /** ms since recorder start. */
  startedAt: number;
  /** When the first segment returned. */
  firstEndedAt: number;
  endedAt: number;
  cancelAt?: number;
  resumeAt?: number;
}

export interface CaseRun {
  testCase: ConformanceCase;
  observations: RunObservation[];
}

export function toObservedOutcome(
  o: RunOutcome,
): RunObservation["outcome"] & { checkpoint?: unknown } {
  const out: RunObservation["outcome"] & { checkpoint?: unknown } = { status: o.status };
  if (o.stopReason !== undefined) out.stopReason = o.stopReason;
  if (o.output !== undefined) out.output = o.output;
  if (o.error !== undefined) out.error = o.error;
  if (o.checkpoint !== undefined) out.checkpoint = o.checkpoint;
  return out;
}
