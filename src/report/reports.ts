import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RequirementStatus, SuiteReport } from "../runner/run-suite.js";
import { AREAS, OWASP_LLM_2025 } from "../spec/requirements.js";
import type { Level } from "../types.js";

const LEVEL_LABEL: Record<Level, string> = {
  core: "Core",
  standard: "Standard",
  hardened: "Hardened",
};

// ---------------------------------------------------------------------------
// JSON

export function toJsonReport(report: SuiteReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Badge (shields.io endpoint schema: https://shields.io/badges/endpoint-badge)

export interface ShieldsBadge {
  schemaVersion: 1;
  label: string;
  message: string;
  color: string;
}

export function toBadge(report: SuiteReport): ShieldsBadge {
  const level = report.achievedLevel;
  const colors: Record<string, string> = {
    hardened: "brightgreen",
    standard: "green",
    core: "yellowgreen",
  };
  return {
    schemaVersion: 1,
    label: `harness conformance v${report.specVersion.split(".").slice(0, 2).join(".")}`,
    message: level ? LEVEL_LABEL[level] : report.complete ? "below Core" : "incomplete run",
    color: level ? (colors[level] as string) : report.complete ? "red" : "lightgrey",
  };
}

// ---------------------------------------------------------------------------
// JUnit XML

export function xmlEscape(s: string): string {
  return (
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: strips characters XML 1.0 forbids
      .replace(/[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
  );
}

export function toJUnit(report: SuiteReport): string {
  const s = report.summary;
  const secs = (ms: number) => (ms / 1000).toFixed(3);
  const name = `harness-conformance (${report.adapter.name})`;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${xmlEscape(name)}" tests="${s.total}" failures="${s.fail}" errors="0" skipped="${s.skip + s.na}" time="${secs(report.durationMs)}">`,
    `  <testsuite name="${xmlEscape(name)}" tests="${s.total}" failures="${s.fail}" errors="0" skipped="${s.skip + s.na}" time="${secs(report.durationMs)}" timestamp="${report.startedAt}">`,
    "    <properties>",
    `      <property name="specVersion" value="${xmlEscape(report.specVersion)}"/>`,
    `      <property name="achievedLevel" value="${report.achievedLevel ?? "none"}"/>`,
    "    </properties>",
  ];
  for (const c of report.cases) {
    const attrs = `classname="${xmlEscape(c.requirement)}" name="${xmlEscape(`${c.id}: ${c.title}`)}" time="${secs(c.durationMs)}"`;
    if (c.status === "pass") {
      lines.push(`    <testcase ${attrs}/>`);
      continue;
    }
    lines.push(`    <testcase ${attrs}>`);
    if (c.status === "fail") {
      const msgs = c.assertions
        .filter((a) => !a.passed)
        .flatMap((a) => a.messages.map((m) => `${a.assertion}: ${m}`));
      lines.push(
        `      <failure message="${xmlEscape(msgs[0] ?? "failed")}" type="ConformanceFailure">${xmlEscape(msgs.join("\n"))}</failure>`,
      );
    } else {
      lines.push(`      <skipped message="${xmlEscape(`${c.status}: ${c.reason ?? ""}`)}"/>`);
    }
    lines.push("    </testcase>");
  }
  lines.push("  </testsuite>", "</testsuites>", "");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Markdown

const ICON: Record<RequirementStatus | "pass" | "fail" | "skip" | "n/a", string> = {
  pass: "PASS",
  fail: "FAIL",
  skip: "SKIP",
  "n/a": "N/A",
  "not-run": "NOT RUN",
};

const mdCell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function toMarkdown(report: SuiteReport): string {
  const s = report.summary;
  const out: string[] = [];
  out.push(`# Harness conformance report: ${report.adapter.name}`, "");
  out.push(
    `Spec v${report.specVersion} · harness-conformance ${report.tool.version} · ${report.startedAt} · ${(report.durationMs / 1000).toFixed(1)} s`,
    "",
  );
  const level = report.achievedLevel ? `**${LEVEL_LABEL[report.achievedLevel]}**` : "**none**";
  out.push(
    `Conformance level reached: ${level}${report.complete ? "" : " (partial run: levels are only assessed on a full run)"}`,
    "",
  );
  out.push(
    `Cases: ${s.pass} passed, ${s.fail} failed, ${s.skip} skipped, ${s.na} not applicable (of ${s.total}).`,
    "",
  );
  out.push(
    "> Levels are self-assessed with this test suite. They show alignment with the spec, not certification or compliance with any external standard.",
    "",
  );

  out.push("## Levels", "", "| Level | Reached |", "| --- | --- |");
  for (const l of ["core", "standard", "hardened"] as Level[]) {
    out.push(`| ${LEVEL_LABEL[l]} | ${report.levels[l] ? "yes" : "no"} |`);
  }
  out.push("");

  out.push("## Requirements", "");
  for (const area of AREAS) {
    const reqs = report.requirements.filter((r) => r.area === area.code);
    if (reqs.length === 0) continue;
    out.push(
      `### ${area.code}: ${area.title}`,
      "",
      "| Requirement | Level | Keyword | Status | Tests |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const r of reqs) {
      out.push(
        `| ${r.id} ${mdCell(r.title)} | ${LEVEL_LABEL[r.level]} | ${r.keyword} | ${ICON[r.status]} | ${r.cases.join(", ") || "-"} |`,
      );
    }
    out.push("");
  }

  const failures = report.cases.filter((c) => c.status === "fail");
  if (failures.length > 0) {
    out.push("## Failures", "");
    for (const c of failures) {
      out.push(`### ${c.id}: ${c.title}`, "");
      for (const a of c.assertions.filter((x) => !x.passed)) {
        for (const m of a.messages) out.push(`- \`${a.assertion}\`: ${m}`);
      }
      out.push("");
    }
  }
  const skipped = report.cases.filter((c) => c.status === "skip" || c.status === "n/a");
  if (skipped.length > 0) {
    out.push("## Skipped and not applicable", "");
    for (const c of skipped) out.push(`- ${c.id} (${c.status}): ${c.reason ?? ""}`);
    out.push("");
  }

  out.push("## OWASP Top 10 for LLM Applications (2025) mapping", "");
  out.push(
    "Requirements below map to OWASP risks; passing them shows the harness has the listed controls, not that the risk is fully mitigated.",
    "",
    "| OWASP | Risk | Requirements | Result |",
    "| --- | --- | --- | --- |",
  );
  for (const [id, title] of Object.entries(OWASP_LLM_2025)) {
    const reqs = report.requirements.filter((r) => r.owasp.includes(id));
    if (reqs.length === 0) {
      out.push(`| ${id} | ${title} | not covered in v0.1 | - |`);
      continue;
    }
    const failed = reqs.filter((r) => r.status === "fail").length;
    const passed = reqs.filter((r) => r.status === "pass").length;
    out.push(
      `| ${id} | ${title} | ${reqs.map((r) => r.id).join(", ")} | ${passed}/${reqs.length} pass${failed ? `, ${failed} fail` : ""} |`,
    );
  }
  out.push("");
  return out.join("\n");
}

/** Write report.json, junit.xml, summary.md and badge.json into `dir`. Returns file paths. */
export function writeReports(report: SuiteReport, dir: string): string[] {
  mkdirSync(dir, { recursive: true });
  const files: Array<[string, string]> = [
    ["report.json", toJsonReport(report)],
    ["junit.xml", toJUnit(report)],
    ["summary.md", toMarkdown(report)],
    ["badge.json", `${JSON.stringify(toBadge(report), null, 2)}\n`],
  ];
  return files.map(([name, text]) => {
    const p = join(dir, name);
    writeFileSync(p, text);
    return p;
  });
}
