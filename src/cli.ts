#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { BUILTIN_ADAPTERS, resolveAdapter } from "./adapters/builtin.js";
import { DEFAULT_CASES_DIR, loadCases } from "./cases/load.js";
import { toBadge, writeReports } from "./report/reports.js";
import type { CaseResult } from "./runner/run-case.js";
import { runSuite } from "./runner/run-suite.js";
import { AREAS, levelRank, REQUIREMENTS, SPEC_VERSION } from "./spec/requirements.js";
import { LEVELS, type Level, type WireFormat } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `harness-conformance ${VERSION} (spec v${SPEC_VERSION})

Usage:
  harness-conformance run --adapter <adapter> [options]
  harness-conformance list [--cases <path>]
  harness-conformance validate [<path>]

Adapters:
  ${Object.keys(BUILTIN_ADAPTERS).join(", ")}
  exec:<command>          run an external process (see docs/adapter-guide.md)
  ./path/to/adapter.js    ES module exporting a HarnessAdapter

Options for run:
  --adapter, -a <spec>    harness adapter (required)
  --out, -o <dir>         report directory (default: ./harness-conformance-report)
  --cases <path>          case file or directory (default: shipped cases; levels only on full runs)
  --only <ids>            comma-separated case or requirement id prefixes, e.g. TCV,LIM-02
  --level <level>         only run requirements up to core | standard | hardened
  --format <format>       force openai | anthropic
  --require-level <level> exit 0 only if this level is reached (otherwise exit 0 only if no failures)
  --hard-limit-ms <n>     per-run hang limit (default 20000)
  --exec-format <f>       exec adapters: wire format the process speaks (default openai)
  --exec-resume           exec adapters: the process supports HC_RESUME_FILE
  --quiet, -q             only print the summary
  --help, -h
  --version, -v
`;

function fail(msg: string): never {
  process.stderr.write(`error: ${msg}\n\n${HELP}`);
  process.exit(2);
}

function parseLevel(v: string | undefined, flag: string): Level | undefined {
  if (v === undefined) return undefined;
  if (!(LEVELS as readonly string[]).includes(v))
    fail(`${flag} must be one of ${LEVELS.join(", ")}`);
  return v as Level;
}

const STATUS_TAG: Record<CaseResult["status"], string> = {
  pass: "PASS",
  fail: "FAIL",
  skip: "SKIP",
  "n/a": "N/A ",
};

async function cmdRun(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      adapter: { type: "string", short: "a" },
      out: { type: "string", short: "o" },
      cases: { type: "string" },
      only: { type: "string" },
      level: { type: "string" },
      format: { type: "string" },
      "require-level": { type: "string" },
      "hard-limit-ms": { type: "string" },
      quiet: { type: "boolean", short: "q" },
      "exec-format": { type: "string" },
      "exec-resume": { type: "boolean" },
    },
    strict: true,
  });
  if (!values.adapter) fail("--adapter is required");
  const format = values.format as WireFormat | undefined;
  if (format && format !== "openai" && format !== "anthropic")
    fail("--format must be openai or anthropic");
  const maxLevel = parseLevel(values.level, "--level");
  const requireLevel = parseLevel(values["require-level"], "--require-level");
  const hardLimitMs = values["hard-limit-ms"] ? Number(values["hard-limit-ms"]) : undefined;
  if (hardLimitMs !== undefined && !(hardLimitMs > 0))
    fail("--hard-limit-ms must be a positive number");

  const execFormat = values["exec-format"] as WireFormat | undefined;
  if (execFormat && execFormat !== "openai" && execFormat !== "anthropic") {
    fail("--exec-format must be openai or anthropic");
  }
  const adapter = await resolveAdapter(values.adapter, {
    execFormats: execFormat ? [execFormat] : undefined,
    execSupportsResume: values["exec-resume"] === true,
  });
  const quiet = values.quiet === true;
  if (!quiet)
    process.stdout.write(
      `harness-conformance ${VERSION}: running spec v${SPEC_VERSION} against '${adapter.name}'\n\n`,
    );
  const report = await runSuite(adapter, {
    casesPath: values.cases,
    only: values.only
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    maxLevel,
    format,
    hardLimitMs,
    onCaseDone: (r) => {
      if (quiet) return;
      process.stdout.write(`  ${STATUS_TAG[r.status]}  ${r.id.padEnd(9)} ${r.title}\n`);
      if (r.status === "fail") {
        for (const a of r.assertions.filter((x) => !x.passed)) {
          for (const m of a.messages) process.stdout.write(`          - ${a.assertion}: ${m}\n`);
        }
      }
    },
  });
  try {
    await adapter.dispose?.();
  } catch {
    /* ignore */
  }
  const outDir = resolve(values.out ?? "harness-conformance-report");
  const files = writeReports(report, outDir);
  const s = report.summary;
  const badge = toBadge(report);
  process.stdout.write(
    `\n${s.pass} passed, ${s.fail} failed, ${s.skip} skipped, ${s.na} n/a · level: ${badge.message}\nReports: ${files.join(", ")}\n`,
  );
  if (requireLevel) {
    const ok =
      report.achievedLevel !== null && levelRank(report.achievedLevel) >= levelRank(requireLevel);
    return ok ? 0 : 1;
  }
  return s.fail > 0 ? 1 : 0;
}

function cmdList(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: { cases: { type: "string" } },
    strict: true,
  });
  const cases = loadCases(values.cases ?? DEFAULT_CASES_DIR);
  for (const area of AREAS) {
    process.stdout.write(`\n${area.code}: ${area.title}\n`);
    for (const r of REQUIREMENTS.filter((x) => x.area === area.code)) {
      const owasp = r.owasp.length ? ` [${r.owasp.join(", ")}]` : "";
      process.stdout.write(
        `  ${r.id} ${r.keyword.padEnd(6)} ${r.level.padEnd(8)} ${r.title}${owasp}\n`,
      );
      for (const c of cases.filter((x) => x.requirement === r.id)) {
        process.stdout.write(`      ${c.id}  ${c.title}\n`);
      }
    }
  }
  return 0;
}

function cmdValidate(argv: string[]): number {
  const path = argv[0] ?? DEFAULT_CASES_DIR;
  try {
    const cases = loadCases(path);
    process.stdout.write(`ok: ${cases.length} case(s) in ${path}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 1;
  }
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "run":
      return cmdRun(rest);
    case "list":
      return cmdList(rest);
    case "validate":
      return cmdValidate(rest);
    case "--version":
    case "-v":
      process.stdout.write(`${VERSION}\n`);
      return 0;
    case undefined:
    case "--help":
    case "-h":
    case "help":
      process.stdout.write(HELP);
      return 0;
    default:
      fail(`unknown command '${cmd}'`);
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  },
);
