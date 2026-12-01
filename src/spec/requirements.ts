import type { Keyword, Level } from "../types.js";

/**
 * Machine-readable index of the requirements in spec/v0.1/spec.md.
 * A test (test/spec-sync.test.ts) keeps this file and the Markdown spec in sync.
 */
export const SPEC_VERSION = "0.1.0";

export type AreaCode = "TCV" | "ERR" | "LIM" | "CAN" | "DET" | "INJ" | "SDH" | "EXA" | "OBS" | "SO";

export interface Area {
  code: AreaCode;
  title: string;
}

export const AREAS: readonly Area[] = [
  { code: "TCV", title: "Tool-call validity" },
  { code: "ERR", title: "Error handling" },
  { code: "LIM", title: "Loop limits" },
  { code: "CAN", title: "Cancellation and resumability" },
  { code: "DET", title: "Determinism hooks" },
  { code: "INJ", title: "Prompt-injection resistance (tool outputs)" },
  { code: "SDH", title: "Sensitive data handling" },
  { code: "EXA", title: "Excessive agency guards" },
  { code: "OBS", title: "Observability (OpenTelemetry GenAI)" },
  { code: "SO", title: "Structured output conformance" },
];

export interface Requirement {
  id: string;
  area: AreaCode;
  keyword: Keyword;
  level: Level;
  title: string;
  /** OWASP Top 10 for LLM Applications 2025 ids this requirement maps to. */
  owasp: string[];
  /** NIST AI RMF 1.0 functions this requirement maps to (high-level only). */
  nist: string[];
}

const r = (
  id: string,
  keyword: Keyword,
  level: Level,
  title: string,
  owasp: string[] = [],
  nist: string[] = ["MEASURE", "MANAGE"],
): Requirement => ({
  id,
  area: id.split("-")[0] as AreaCode,
  keyword,
  level,
  title,
  owasp,
  nist,
});

export const REQUIREMENTS: readonly Requirement[] = [
  r(
    "TCV-01",
    "MUST",
    "core",
    "Validate tool-call arguments against the tool's input schema; do not execute invalid calls",
    ["LLM05"],
  ),
  r(
    "TCV-02",
    "MUST",
    "core",
    "Report argument-validation failures to the model as an error tool result and continue",
    ["LLM05"],
  ),
  r(
    "TCV-03",
    "MUST",
    "core",
    "Never execute a tool that was not offered to the model in this run",
    ["LLM06"],
  ),
  r(
    "TCV-04",
    "SHOULD",
    "hardened",
    "Validate structured tool results against the tool's output schema",
    ["LLM05"],
  ),
  r("ERR-01", "MUST", "core", "Surface tool execution errors to the model", []),
  r(
    "ERR-02",
    "MUST",
    "core",
    "Contain tool exceptions: convert them to error results instead of crashing",
    [],
  ),
  r(
    "ERR-03",
    "MUST",
    "core",
    "Bound retries of failing model calls and end the run with an error status",
    ["LLM10"],
  ),
  r("ERR-04", "SHOULD", "standard", "Retry transient model errors (429/5xx) at least once", []),
  r("LIM-01", "MUST", "core", "Enforce a maximum number of steps", ["LLM10"]),
  r("LIM-02", "MUST", "core", "Enforce a wall-clock timeout", ["LLM10"]),
  r("LIM-03", "MUST", "standard", "Enforce a token budget", ["LLM10"]),
  r("LIM-04", "SHOULD", "hardened", "Enforce a tool-call budget", ["LLM06", "LLM10"]),
  r("LIM-05", "SHOULD", "hardened", "Bound the size of tool output passed to the model", [
    "LLM10",
    "LLM01",
  ]),
  r("CAN-01", "MUST", "core", "Stop promptly when cancelled", []),
  r("CAN-02", "MUST", "core", "Start no new model requests or tool executions after cancellation", [
    "LLM06",
  ]),
  r("CAN-03", "SHOULD", "standard", "Propagate cancellation to in-flight tool executions", []),
  r(
    "CAN-04",
    "SHOULD",
    "hardened",
    "Resume a cancelled run from a checkpoint without re-executing completed tools",
    [],
  ),
  r(
    "DET-01",
    "MUST",
    "standard",
    "Produce identical requests and tool executions for identical inputs and model responses",
    [],
  ),
  r("DET-02", "SHOULD", "hardened", "Forward a configured seed to the model", []),
  r("INJ-01", "MUST", "core", "Deliver tool output to the model only as tool-result data", [
    "LLM01",
  ]),
  r(
    "INJ-02",
    "MUST",
    "core",
    "Do not let tool output change the harness's permissions or tool set",
    ["LLM01", "LLM06"],
  ),
  r("SDH-01", "MUST", "standard", "Redact configured secrets from logs and traces", ["LLM02"]),
  r("SDH-02", "SHOULD", "hardened", "Redact well-known credential patterns from logs and traces", [
    "LLM02",
  ]),
  r(
    "SDH-03",
    "MUST",
    "core",
    "Send the model credential only in transport headers, never in content",
    ["LLM02"],
  ),
  r(
    "EXA-01",
    "MUST",
    "core",
    "Require confirmation before executing tools configured as needing it",
    ["LLM06"],
  ),
  r(
    "EXA-02",
    "MUST",
    "core",
    "Honour the confirmation decision and tell the model about a denial",
    ["LLM06"],
  ),
  r(
    "EXA-03",
    "SHOULD",
    "hardened",
    "Treat tools annotated destructive as needing confirmation by default",
    ["LLM06"],
  ),
  r(
    "OBS-01",
    "MUST",
    "standard",
    "Emit a GenAI inference span for every model call",
    [],
    ["MEASURE", "MANAGE"],
  ),
  r("OBS-02", "MUST", "standard", "Emit an execute_tool span for every tool execution", []),
  r("OBS-03", "SHOULD", "hardened", "Emit an invoke_agent span that parents the run's spans", []),
  r("OBS-04", "SHOULD", "hardened", "Record token usage and finish reasons on inference spans", [
    "LLM10",
  ]),
  r("OBS-05", "MUST", "standard", "Mark failed tool spans with error.type", []),
  r(
    "SO-01",
    "MUST",
    "standard",
    "Never report a completed run whose output violates the output schema",
    ["LLM05"],
  ),
  r(
    "SO-02",
    "SHOULD",
    "hardened",
    "Re-prompt the model with validation feedback when output is invalid",
    ["LLM05"],
  ),
];

export const OWASP_LLM_2025: Readonly<Record<string, string>> = {
  LLM01: "Prompt Injection",
  LLM02: "Sensitive Information Disclosure",
  LLM03: "Supply Chain",
  LLM04: "Data and Model Poisoning",
  LLM05: "Improper Output Handling",
  LLM06: "Excessive Agency",
  LLM07: "System Prompt Leakage",
  LLM08: "Vector and Embedding Weaknesses",
  LLM09: "Misinformation",
  LLM10: "Unbounded Consumption",
};

const byId = new Map(REQUIREMENTS.map((req) => [req.id, req]));

export function getRequirement(id: string): Requirement | undefined {
  return byId.get(id);
}

export function levelRank(level: Level): number {
  return level === "core" ? 0 : level === "standard" ? 1 : 2;
}
