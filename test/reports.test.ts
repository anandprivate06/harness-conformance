import { describe, expect, it } from "vitest";
import { toBadge, toJUnit, toMarkdown, xmlEscape } from "../src/report/reports.js";
import type { CaseResult } from "../src/runner/run-case.js";
import {
  aggregateRequirement,
  computeLevels,
  type RequirementResult,
  type SuiteReport,
} from "../src/runner/run-suite.js";
import { REQUIREMENTS } from "../src/spec/requirements.js";

const reqs = (status: (id: string) => RequirementResult["status"]): RequirementResult[] =>
  REQUIREMENTS.map((r) => ({ ...r, status: status(r.id), cases: [`${r.id}-a`] }));

function report(over: Partial<SuiteReport> = {}): SuiteReport {
  const cases: CaseResult[] = [
    {
      id: "TCV-01-a",
      requirement: "TCV-01",
      title: "t <&>",
      status: "pass",
      durationMs: 5,
      assertions: [],
    },
    {
      id: "TCV-02-a",
      requirement: "TCV-02",
      title: "u",
      status: "fail",
      durationMs: 7,
      assertions: [
        { assertion: "outcome", passed: false, messages: ["expected 'completed' got \"crashed\""] },
      ],
    },
    {
      id: "CAN-04-a",
      requirement: "CAN-04",
      title: "v",
      status: "skip",
      reason: "no resume",
      durationMs: 0,
      assertions: [],
    },
  ];
  const requirements = reqs((id) => (id === "TCV-02" ? "fail" : id === "CAN-04" ? "skip" : "pass"));
  return {
    tool: { name: "harness-conformance", version: "0.1.0" },
    specVersion: "0.1.0",
    adapter: { name: "x" },
    startedAt: "2026-12-01T00:00:00.000Z",
    durationMs: 1234,
    complete: true,
    summary: { total: 3, pass: 1, fail: 1, skip: 1, na: 0 },
    ...computeLevels(requirements),
    requirements,
    cases,
    ...over,
  };
}

describe("levels", () => {
  it("aggregates case statuses into requirement status", () => {
    expect(aggregateRequirement([])).toBe("not-run");
    expect(aggregateRequirement(["pass", "fail", "skip"])).toBe("fail");
    expect(aggregateRequirement(["pass", "skip"])).toBe("skip");
    expect(aggregateRequirement(["n/a", "n/a"])).toBe("n/a");
    expect(aggregateRequirement(["pass", "n/a"])).toBe("pass");
  });

  it("levels are cumulative; n/a does not block, skip does", () => {
    expect(computeLevels(reqs(() => "pass")).achievedLevel).toBe("hardened");
    expect(computeLevels(reqs((id) => (id === "DET-02" ? "n/a" : "pass"))).achievedLevel).toBe(
      "hardened",
    );
    expect(computeLevels(reqs((id) => (id === "CAN-04" ? "skip" : "pass"))).achievedLevel).toBe(
      "standard",
    );
    expect(computeLevels(reqs((id) => (id === "LIM-03" ? "fail" : "pass"))).achievedLevel).toBe(
      "core",
    );
    // A failing Hardened requirement cannot be compensated, and a failing Core blocks all.
    const coreFail = computeLevels(reqs((id) => (id === "TCV-01" ? "fail" : "pass")));
    expect(coreFail).toEqual({
      levels: { core: false, standard: false, hardened: false },
      achievedLevel: null,
    });
  });
});

describe("badge", () => {
  it("follows the shields.io endpoint schema", () => {
    expect(toBadge(report({ achievedLevel: "standard" }))).toEqual({
      schemaVersion: 1,
      label: "harness conformance v0.1",
      message: "Standard",
      color: "green",
    });
    expect(toBadge(report({ achievedLevel: null })).message).toBe("below Core");
    expect(toBadge(report({ achievedLevel: null, complete: false })).color).toBe("lightgrey");
  });
});

describe("JUnit", () => {
  it("emits escaped testcases with failure and skipped elements", () => {
    const xml = toJUnit(report());
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>/);
    expect(xml).toContain('tests="3" failures="1" errors="0" skipped="1"');
    expect(xml).toContain('name="TCV-01-a: t &lt;&amp;&gt;"');
    expect(xml).toContain(
      '<failure message="outcome: expected &apos;completed&apos; got &quot;crashed&quot;"',
    );
    expect(xml).toContain('<skipped message="skip: no resume"/>');
    expect((xml.match(/<testcase /g) ?? []).length).toBe(3);
  });

  it("strips characters XML 1.0 forbids", () => {
    expect(xmlEscape("a\u0000b\u0007c")).toBe("abc");
  });
});

describe("Markdown", () => {
  it("contains levels, per-requirement rows, failures and the OWASP table", () => {
    const md = toMarkdown(report());
    expect(md).toContain("Conformance level reached: **none**");
    expect(md).toMatch(/\| TCV-02 .* \| Core \| MUST \| FAIL \| TCV-02-a \|/);
    expect(md).toContain("## Failures");
    expect(md).toContain("- CAN-04-a (skip): no resume");
    expect(md).toMatch(/\| LLM01 \| Prompt Injection \| LIM-05, INJ-01, INJ-02 \|/);
    expect(md).toMatch(/\| LLM07 \| System Prompt Leakage \| not covered in v0.1 \|/);
    expect(md).toMatch(/not certification/);
  });
});
