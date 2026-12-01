import { loadCases } from "../cases/load.js";
import type { ConformanceCase } from "../cases/types.js";
import {
  getRequirement,
  levelRank,
  REQUIREMENTS,
  type Requirement,
  SPEC_VERSION,
} from "../spec/requirements.js";
import type { HarnessAdapter, Level, WireFormat } from "../types.js";
import { LEVELS } from "../types.js";
import { VERSION } from "../version.js";
import { type CaseResult, runCase } from "./run-case.js";

export type RequirementStatus = "pass" | "fail" | "skip" | "n/a" | "not-run";

export interface RequirementResult extends Requirement {
  status: RequirementStatus;
  cases: string[];
}

export interface SuiteReport {
  tool: { name: "harness-conformance"; version: string };
  specVersion: string;
  adapter: { name: string; description?: string };
  format?: WireFormat;
  startedAt: string;
  durationMs: number;
  /** True when every shipped case ran (no filter). Levels are only claimed for complete runs. */
  complete: boolean;
  summary: { total: number; pass: number; fail: number; skip: number; na: number };
  levels: Record<Level, boolean>;
  achievedLevel: Level | null;
  requirements: RequirementResult[];
  cases: CaseResult[];
}

export interface RunSuiteOptions {
  /** Case file or directory. Default: the shipped cases. */
  casesPath?: string;
  /** Pre-loaded cases (overrides casesPath). */
  cases?: ConformanceCase[];
  /** Only run cases whose id or requirement id starts with one of these. */
  only?: string[];
  /** Only run cases for requirements at or below this level. */
  maxLevel?: Level;
  format?: WireFormat;
  hardLimitMs?: number;
  onCaseDone?(result: CaseResult): void;
}

export function aggregateRequirement(statuses: CaseResult["status"][]): RequirementStatus {
  if (statuses.length === 0) return "not-run";
  if (statuses.includes("fail")) return "fail";
  if (statuses.includes("skip")) return "skip";
  if (statuses.every((s) => s === "n/a")) return "n/a";
  return "pass";
}

/**
 * Level L is achieved when every requirement at level <= L passed (or is not applicable to
 * the wire format). Skipped or not-run requirements block the level. Spec §4.
 */
export function computeLevels(reqs: RequirementResult[]): {
  levels: Record<Level, boolean>;
  achievedLevel: Level | null;
} {
  const levels = {} as Record<Level, boolean>;
  let achieved: Level | null = null;
  let ok = true;
  for (const level of LEVELS) {
    ok =
      ok &&
      reqs.filter((r) => r.level === level).every((r) => r.status === "pass" || r.status === "n/a");
    levels[level] = ok;
    if (ok) achieved = level;
  }
  return { levels, achievedLevel: achieved };
}

export async function runSuite(
  adapter: HarnessAdapter,
  opts: RunSuiteOptions = {},
): Promise<SuiteReport> {
  const all = opts.cases ?? loadCases(opts.casesPath);
  const selected = all.filter((c) => {
    if (opts.only?.length && !opts.only.some((p) => c.id.startsWith(p) || c.requirement === p)) {
      return false;
    }
    if (opts.maxLevel) {
      const req = getRequirement(c.requirement);
      if (req && levelRank(req.level) > levelRank(opts.maxLevel)) return false;
    }
    return true;
  });
  const started = new Date();
  const t0 = Date.now();
  const results: CaseResult[] = [];
  for (const c of selected) {
    const r = await runCase(adapter, c, { format: opts.format, hardLimitMs: opts.hardLimitMs });
    results.push(r);
    opts.onCaseDone?.(r);
  }
  const requirements: RequirementResult[] = REQUIREMENTS.map((req) => {
    const mine = results.filter((r) => r.requirement === req.id);
    return {
      ...req,
      status: aggregateRequirement(mine.map((m) => m.status)),
      cases: mine.map((m) => m.id),
    };
  });
  const complete = selected.length === all.length && opts.cases === undefined && !opts.casesPath;
  const { levels, achievedLevel } = computeLevels(requirements);
  return {
    tool: { name: "harness-conformance", version: VERSION },
    specVersion: SPEC_VERSION,
    adapter: { name: adapter.name, description: adapter.description },
    format: opts.format,
    startedAt: started.toISOString(),
    durationMs: Date.now() - t0,
    complete,
    summary: {
      total: results.length,
      pass: results.filter((r) => r.status === "pass").length,
      fail: results.filter((r) => r.status === "fail").length,
      skip: results.filter((r) => r.status === "skip").length,
      na: results.filter((r) => r.status === "n/a").length,
    },
    levels: complete ? levels : { core: false, standard: false, hardened: false },
    achievedLevel: complete ? achievedLevel : null,
    requirements,
    cases: results,
  };
}
