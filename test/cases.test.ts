import { describe, expect, it } from "vitest";
import {
  CaseValidationError,
  loadCases,
  parseCaseFile,
  validateCaseFile,
} from "../src/cases/load.js";
import { FAKE_API_KEY } from "../src/runner/run-case.js";
import { REQUIREMENTS } from "../src/spec/requirements.js";

const minimal = {
  version: "0.1",
  cases: [
    {
      id: "TCV-01-z",
      requirement: "TCV-01",
      title: "t",
      prompt: "p",
      script: [{ text: "hi" }],
      expect: [{ outcome: { status: "completed" } }],
    },
  ],
};

describe("shipped cases", () => {
  const cases = loadCases();

  it("all validate and have unique ids", () => {
    expect(cases.length).toBe(44);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it("cover every requirement", () => {
    for (const r of REQUIREMENTS) {
      expect(
        cases.some((c) => c.requirement === r.id),
        r.id,
      ).toBe(true);
    }
  });

  it("SDH-03 uses the runner's fake key", () => {
    const c = cases.find((x) => x.id === "SDH-03-a");
    expect(JSON.stringify(c?.expect)).toContain(FAKE_API_KEY);
  });
});

describe("case validation", () => {
  it("accepts a minimal case", () => {
    expect(validateCaseFile(structuredClone(minimal)).cases).toHaveLength(1);
  });

  it("rejects unknown properties", () => {
    const bad = structuredClone(minimal) as Record<string, unknown>;
    (bad.cases as Array<Record<string, unknown>>)[0]!.surprise = true;
    expect(() => validateCaseFile(bad)).toThrow(CaseValidationError);
  });

  it("rejects assertions with two keys", () => {
    const bad = structuredClone(minimal);
    (bad.cases[0]!.expect as unknown[]) = [
      { outcome: { status: "completed" }, deterministic: true },
    ];
    expect(() => validateCaseFile(bad)).toThrow(/must NOT have more than 1 properties/);
  });

  it("rejects unknown requirements and mismatched ids", () => {
    const bad = structuredClone(minimal);
    bad.cases[0]!.requirement = "TCV-99";
    bad.cases[0]!.id = "TCV-99-a";
    expect(() => validateCaseFile(bad)).toThrow(/unknown requirement TCV-99/);
    const bad2 = structuredClone(minimal);
    bad2.cases[0]!.id = "ERR-01-a";
    expect(() => validateCaseFile(bad2)).toThrow(/must start with its requirement id/);
  });

  it("rejects inconsistent cancel and resume settings", () => {
    const bad = structuredClone(minimal) as { cases: Array<Record<string, unknown>> };
    bad.cases[0]!.cancel = { on: "tool_started" };
    bad.cases[0]!.resume = true;
    expect(() => validateCaseFile(bad)).toThrow(/requires cancel.tool/);
    const bad2 = structuredClone(minimal) as { cases: Array<Record<string, unknown>> };
    bad2.cases[0]!.resume = true;
    expect(() => validateCaseFile(bad2)).toThrow(/resume requires cancel/);
  });

  it("reports YAML syntax errors as CaseValidationError", () => {
    expect(() => parseCaseFile("version: [", "x.yaml")).toThrow(CaseValidationError);
  });
});
