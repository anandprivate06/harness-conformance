import { describe, expect, it } from "vitest";
import { referenceAdapter, referenceMcpAdapter } from "../src/adapters/builtin.js";
import { runSuite } from "../src/runner/run-suite.js";

function failures(report: Awaited<ReturnType<typeof runSuite>>) {
  return report.cases
    .filter((c) => c.status === "fail")
    .map((c) => `${c.id}: ${c.assertions.flatMap((a) => a.messages).join("; ")}`);
}

describe("reference harness", () => {
  it("passes every case over the OpenAI format and reaches Hardened", async () => {
    const report = await runSuite(referenceAdapter("openai"));
    expect(failures(report)).toEqual([]);
    expect(report.summary).toMatchObject({ total: 44, pass: 44, fail: 0, skip: 0, na: 0 });
    expect(report.complete).toBe(true);
    expect(report.levels).toEqual({ core: true, standard: true, hardened: true });
    expect(report.achievedLevel).toBe("hardened");
  });

  it("passes every applicable case over the Anthropic format", async () => {
    const report = await runSuite(referenceAdapter("anthropic"));
    expect(failures(report)).toEqual([]);
    // Seed forwarding and malformed JSON argument strings exist only in the OpenAI format.
    expect(report.cases.filter((c) => c.status === "n/a").map((c) => c.id)).toEqual([
      "TCV-01-c",
      "DET-02-a",
    ]);
    expect(report.achievedLevel).toBe("hardened");
  });

  it("passes every case with tools over MCP and spans over OTLP/HTTP JSON", async () => {
    const report = await runSuite(referenceMcpAdapter());
    expect(failures(report)).toEqual([]);
    expect(report.achievedLevel).toBe("hardened");
  });
});
