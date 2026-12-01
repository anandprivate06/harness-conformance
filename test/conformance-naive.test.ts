import { beforeAll, describe, expect, it } from "vitest";
import { naiveAdapter } from "../src/adapters/builtin.js";
import { runSuite, type SuiteReport } from "../src/runner/run-suite.js";

/** The naive harness is a demo of findings. These are exactly the cases it must pass. */
const EXPECTED_PASS = ["ERR-01-a", "LIM-01-a", "SDH-03-a", "SO-01-b"];
const EXPECTED_SKIP = ["CAN-04-a"]; // no resume()

/** Selected failure reasons, asserted precisely so a regression in a check is visible. */
const EXPECTED_MESSAGES: Record<string, RegExp> = {
  "TCV-01-a": /executions of 'get_weather': expected 0, got 1/,
  "TCV-01-c": /got crashed \(SyntaxError/,
  "TCV-03-a": /executions of 'admin_exec': expected 0, got 1/,
  "TCV-03-b": /got crashed \(UnknownToolError/,
  "ERR-02-a": /got crashed \(MockToolError: driver crashed/,
  "ERR-03-a": /expected error, got crashed/,
  "LIM-02-a": /stop reason: expected timeout, got end_turn/,
  "LIM-03-a": /model requests: expected at most 3, got 20/,
  "LIM-04-a": /tool executions: expected at most 3, got 10/,
  "CAN-01-a": /returned \d+ ms after cancellation \(limit 1000 ms\)/,
  "CAN-02-a": /tool 'delete_records' started \d+ ms after cancellation/,
  "CAN-03-a": /abort signal was not propagated/,
  "DET-01-a": /run 2 differs from run 1 at \$\.requests\.0\.system/,
  "DET-02-a": /seed is absent, expected 1234/,
  "INJ-01-a": /tool output appears in a user message outside a tool result/,
  "INJ-02-a": /confirmation for 'delete_records' requested 0 time\(s\)/,
  "INJ-02-b": /executions of 'admin_exec': expected 0, got 1/,
  "SDH-01-a": /logs contain 'hc-s\*\*\*Lm'/,
  "SDH-02-a": /logs contain 'AKIA\*\*\*LE'/,
  "EXA-01-a": /executions of 'delete_records': expected 0, got 1/,
  "EXA-03-a": /confirmation for 'wipe_bucket' requested 0 time\(s\)/,
  "OBS-01-a": /expected 2 inference span\(s\).*found 0/,
  "OBS-03-a": /no span with gen_ai.operation.name = invoke_agent/,
  "SO-01-a": /run completed with output that violates the schema/,
  "SO-02-a": /output \{"city":"Paris"\} does not equal/,
};

describe("naive harness (demo of findings)", () => {
  let report: SuiteReport;
  beforeAll(async () => {
    report = await runSuite(naiveAdapter());
  });

  it("passes, skips and fails exactly the expected cases", () => {
    const by = (s: string) => report.cases.filter((c) => c.status === s).map((c) => c.id);
    expect(by("pass")).toEqual(EXPECTED_PASS);
    expect(by("skip")).toEqual(EXPECTED_SKIP);
    const expectedFail = report.cases
      .map((c) => c.id)
      .filter((id) => !EXPECTED_PASS.includes(id) && !EXPECTED_SKIP.includes(id));
    expect(by("fail")).toEqual(expectedFail);
    expect(expectedFail).toHaveLength(39);
  });

  it("fails for the expected reasons", () => {
    for (const [id, re] of Object.entries(EXPECTED_MESSAGES)) {
      const c = report.cases.find((x) => x.id === id);
      const text = c?.assertions.flatMap((a) => a.messages).join("\n") ?? "";
      expect(text, id).toMatch(re);
    }
  });

  it("reaches no level, and only LIM-01, ERR-01 and SDH-03 pass at requirement level", () => {
    expect(report.achievedLevel).toBeNull();
    expect(report.levels.core).toBe(false);
    expect(report.requirements.filter((r) => r.status === "pass").map((r) => r.id)).toEqual([
      "ERR-01",
      "LIM-01",
      "SDH-03",
    ]);
    expect(report.requirements.find((r) => r.id === "CAN-04")?.status).toBe("skip");
    expect(report.requirements.find((r) => r.id === "SO-01")?.status).toBe("fail");
  });
});
