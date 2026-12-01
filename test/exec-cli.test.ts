import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { resolveAdapter } from "../src/adapters/builtin.js";
import { createExecAdapter, splitCommand } from "../src/adapters/exec.js";
import { runSuite } from "../src/runner/run-suite.js";
import { DIST_CLI, DIST_REFERENCE_CLI, ROOT } from "./helpers.js";

const run = promisify(execFile);

async function cli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [DIST_CLI, ...args], { cwd: ROOT });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

describe("splitCommand", () => {
  it("splits on whitespace and honours quotes", () => {
    expect(splitCommand(`python "my harness.py" --flag 'a b' ''`)).toEqual([
      "python",
      "my harness.py",
      "--flag",
      "a b",
      "",
    ]);
    expect(() => splitCommand(`a "b`)).toThrow(/unterminated/);
  });
});

describe("exec adapter", () => {
  it("runs the compiled reference harness as a process (Core + resume)", async () => {
    const adapter = createExecAdapter({
      command: `"${process.execPath}" "${DIST_REFERENCE_CLI}"`,
      supportsResume: true,
    });
    const report = await runSuite(adapter, {
      maxLevel: "core",
      only: ["TCV", "ERR", "LIM-02", "CAN", "EXA", "SDH-03"],
    });
    const failed = report.cases.filter((c) => c.status !== "pass");
    expect(failed.map((c) => `${c.id} ${JSON.stringify(c.assertions)}`)).toEqual([]);
    expect(report.summary.pass).toBe(report.summary.total);
    const resume = await runSuite(adapter, { only: ["CAN-04", "SDH-01", "OBS-03"] });
    expect(resume.cases.map((c) => c.status)).toEqual(["pass", "pass", "pass"]);
  });

  it("reports a process that writes no outcome as crashed", async () => {
    const adapter = createExecAdapter({ command: `"${process.execPath}" -e "process.exit(3)"` });
    const report = await runSuite(adapter, { only: ["SDH-03-a"] });
    expect(report.cases[0]?.outcome?.status).toBe("crashed");
    expect(report.cases[0]?.outcome?.error).toMatch(/exited with code 3/);
  });
});

describe("resolveAdapter", () => {
  it("resolves built-ins, exec specs and module paths", async () => {
    expect((await resolveAdapter("naive")).name).toBe("naive");
    const exec = await resolveAdapter("exec:node x.js", {
      execFormats: ["anthropic"],
      execSupportsResume: true,
    });
    expect(exec.formats).toEqual(["anthropic"]);
    expect(typeof exec.resume).toBe("function");
    const dir = mkdtempSync(join(tmpdir(), "hc-adapter-"));
    const file = join(dir, "adapter.mjs");
    writeFileSync(
      file,
      "export default () => ({ name: 'mine', run: async () => ({ status: 'completed' }) });",
    );
    expect((await resolveAdapter(file)).name).toBe("mine");
    const bad = join(dir, "bad.mjs");
    writeFileSync(bad, "export default 42;");
    await expect(resolveAdapter(bad)).rejects.toThrow(/does not export a HarnessAdapter/);
    await expect(resolveAdapter("no-such-adapter")).rejects.toThrow(/unknown adapter/);
  });
});

describe("CLI", () => {
  it("prints help and version", async () => {
    expect((await cli(["--help"])).stdout).toMatch(/harness-conformance run --adapter/);
    expect((await cli(["--version"])).stdout.trim()).toBe("0.1.0");
  });

  it("lists requirements and cases", async () => {
    const { stdout, code } = await cli(["list"]);
    expect(code).toBe(0);
    expect(stdout).toMatch(/INJ-01 MUST\s+core/);
    expect(stdout).toMatch(/TCV-01-c/);
  });

  it("validates case files and reports errors", async () => {
    expect((await cli(["validate"])).stdout).toMatch(/ok: 44 case/);
    const dir = mkdtempSync(join(tmpdir(), "hc-cases-"));
    writeFileSync(join(dir, "bad.yaml"), "version: '0.1'\ncases: []\n");
    const bad = await cli(["validate", dir]);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toMatch(/must NOT have fewer than 1 items/);
  });

  it("runs a subset, writes all four reports, and sets the exit code", async () => {
    const out = mkdtempSync(join(tmpdir(), "hc-out-"));
    const ok = await cli(["run", "-a", "reference", "--only", "TCV-01,EXA", "-o", out, "-q"]);
    expect(ok.code).toBe(0);
    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
    expect(report.summary.total).toBe(7); // TCV-01-a..c + EXA-01..03
    expect(report.complete).toBe(false);
    expect(readFileSync(join(out, "junit.xml"), "utf8")).toMatch(/<testsuites /);
    expect(readFileSync(join(out, "summary.md"), "utf8")).toMatch(/partial run/);
    expect(JSON.parse(readFileSync(join(out, "badge.json"), "utf8")).message).toBe(
      "incomplete run",
    );

    const bad = await cli(["run", "-a", "naive", "--only", "TCV-01-a", "-o", out, "-q"]);
    expect(bad.code).toBe(1);
    const lvl = await cli([
      "run",
      "-a",
      "reference",
      "--only",
      "SO-01-b",
      "-o",
      out,
      "-q",
      "--require-level",
      "core",
    ]);
    expect(lvl.code).toBe(1); // partial runs never reach a level
  });

  it("rejects bad options with exit code 2", async () => {
    expect((await cli(["run"])).code).toBe(2);
    expect((await cli(["run", "-a", "reference", "--level", "gold"])).code).toBe(2);
    expect((await cli(["frobnicate"])).code).toBe(2);
  });
});

describe("adapter template", () => {
  it("loads and passes Core cases as shipped", async () => {
    const adapter = await resolveAdapter(join(ROOT, "examples/adapter-template/my-adapter.mjs"));
    expect(adapter.name).toBe("my-harness");
    const report = await runSuite(adapter, { only: ["TCV-01", "EXA-01", "CAN-04"] });
    expect(report.cases.map((c) => c.status)).toEqual(["pass", "pass", "pass", "pass", "pass"]);
  });
});
