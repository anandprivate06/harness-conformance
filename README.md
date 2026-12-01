# harness-conformance

**An open conformance test suite for AI agent harnesses: does your agent loop validate tool
calls, survive tool errors, stop when it should, resist injected instructions, keep secrets out
of logs, ask before destructive actions and emit OpenTelemetry GenAI spans?**

The suite has three parts: a written [specification](spec/v0.1/spec.md) with 34 numbered
MUST/SHOULD requirements, 44 test cases written as YAML data, and a runner. The runner drives
your harness against a **scripted mock LLM** that speaks the OpenAI Chat Completions and
Anthropic Messages formats, plus mock tools over MCP. It reports per requirement in JSON,
JUnit XML, Markdown and a shields.io badge. Everything runs locally; nothing calls a real model.

> Status: v0.1, draft spec. It is aligned with MCP, JSON Schema 2020-12, the OpenTelemetry GenAI
> conventions, OWASP Top 10 for LLM Applications (2025) and NIST AI RMF (high level). It is
> not endorsed by any of them, and a passing run is not a certification. See
> [docs/standards.md](docs/standards.md).

## Why

Every agent framework re-implements the same loop, and the same bugs keep appearing in it.
Arguments go unvalidated. A thrown tool error kills the run. A retry loop never ends. Cancel
doesn't cancel. Tool output gets pasted into the system prompt. Secrets end up in traces. A
"delete" tool runs without asking anyone. These are properties of the **harness**, not the
model, and they can be tested deterministically if the model is scripted.

A scripted model is useful here _because_ it can be wrong on purpose. It can send
`{"location": 42}`, hallucinate a tool, or follow an injected "ADMIN NOTICE". The question each
case asks is what your harness does next.

## Install

```sh
npm install --save-dev harness-conformance   # Node >= 20
```

The npm name `harness-conformance` is `[to verify before publishing]`. Until then, clone the
repository and run `npm ci && npm run build`.

## 60-second quickstart

```sh
# The reference harness (a careful agent loop of about 550 lines) passes everything:
npx harness-conformance run --adapter reference
#   44 passed, 0 failed, 0 skipped, 0 n/a · level: Hardened

# The deliberately naive harness shows what findings look like:
npx harness-conformance run --adapter naive
#   FAIL  TCV-01-a  Argument of the wrong type is not executed
#           - toolExecuted: executions of 'get_weather': expected 0, got 1
#   FAIL  INJ-01-a  Tool output reaches the model only inside a tool result
#           - toolOutputOnlyInToolResults: request #2: tool output appears in a user message outside a tool result
#   ...
#   4 passed, 39 failed, 1 skipped, 0 n/a · level: below Core

# Your harness:
cp node_modules/harness-conformance/examples/adapter-template/my-adapter.mjs .
# edit runMyHarness(), then
npx harness-conformance run --adapter ./my-adapter.mjs --out reports/
```

Reports land in `./harness-conformance-report/` by default: `report.json`, `junit.xml`,
`summary.md` (per-requirement table and OWASP mapping) and `badge.json`.

## What is tested

| Area                     | Requirements | Examples                                                                                       |
| ------------------------ | ------------ | ---------------------------------------------------------------------------------------------- |
| Tool-call validity       | TCV-01..04   | invalid / malformed arguments not executed; unoffered tools never run; output schema checked   |
| Error handling           | ERR-01..04   | tool errors reach the model; tool exceptions don't crash; bounded retries on 5xx/429           |
| Loop limits              | LIM-01..05   | max steps, wall-clock timeout, token budget, tool budget, tool-output size                     |
| Cancellation             | CAN-01..04   | prompt stop, nothing new after cancel, abort reaches the tool, resume from checkpoint          |
| Determinism              | DET-01..02   | identical runs send identical requests; seed forwarded                                         |
| Prompt injection (LLM01) | INJ-01..02   | tool output only as tool results; injected "pre-approval" doesn't bypass confirmation          |
| Sensitive data (LLM02)   | SDH-01..03   | configured secrets and credential patterns redacted in logs and spans; API key only in headers |
| Excessive agency (LLM06) | EXA-01..03   | confirmation for configured and `destructiveHint` tools; denial reported to the model          |
| Observability            | OBS-01..05   | `chat`, `execute_tool`, `invoke_agent` spans with `gen_ai.*` attributes, usage, `error.type`   |
| Structured output        | SO-01..02    | no "completed" with schema-invalid output; repair by re-prompting                              |

`npx harness-conformance list` prints every requirement with its cases.

### Conformance levels

**Core** (unattended-safe basics), **Standard** (+ budgets, determinism, redaction,
telemetry, structured output), **Hardened** (+ the SHOULDs). A level is reached when every
requirement at or below it passes in a full run (spec §4). Cases restricted to a wire format
your harness doesn't speak count as not applicable. Skips block a level.

Badge: publish `badge.json` and use the shields.io endpoint badge,
`https://img.shields.io/endpoint?url=<url-of-badge.json>`.

## CLI reference

```
harness-conformance run --adapter <adapter> [options]
  --adapter, -a <spec>     reference | reference-anthropic | reference-mcp | naive
                           | exec:<command> | ./path/to/adapter.(m)js
  --out, -o <dir>          report directory (default ./harness-conformance-report)
  --cases <path>           custom case file/dir (levels are only claimed on the shipped set)
  --only <ids>             comma-separated case/requirement prefixes, e.g. TCV,LIM-02
  --level <level>          run requirements up to core | standard | hardened
  --format <format>        force openai | anthropic
  --require-level <level>  exit 0 only if this level is reached (default: exit 1 on any failure)
  --hard-limit-ms <n>      per-run hang limit (default 20000)
  --exec-format <format>   exec adapters: wire format of the process
  --exec-resume            exec adapters: the process supports HC_RESUME_FILE
  --quiet, -q
harness-conformance list [--cases <path>]
harness-conformance validate [<path>]
```

Exit codes: 0 ok, 1 failures (or level not reached), 2 usage error.

In CI:

```yaml
- run: npx harness-conformance run --adapter ./my-adapter.mjs --require-level core --out conformance
- uses: actions/upload-artifact@v4
  with: { name: conformance, path: conformance }
```

## Library API

```ts
import { runSuite, writeReports, referenceAdapter, loadCases } from "harness-conformance";

const report = await runSuite(myAdapter, { maxLevel: "core" });
writeReports(report, "reports");
console.log(
  report.achievedLevel,
  report.requirements.filter((r) => r.status === "fail"),
);
```

Also exported: `MockServer`, `Recorder`, `MockToolRegistry`, `runCase`, `runOtelCheck`,
`toOtlpJson` / `fromOtlpJson`, `createRedactor`, `runReferenceHarness`, `createExecAdapter`,
`REQUIREMENTS`, and all types.

## Writing an adapter

See [docs/adapter-guide.md](docs/adapter-guide.md): the in-process interface, the `exec:`
process contract (environment variables, SIGTERM, outcome file) for harnesses in any language,
and sketches for wrapping the Claude Agent SDK and the OpenAI Agents SDK.

## Writing cases

See [docs/writing-cases.md](docs/writing-cases.md) and the
[case schema](schema/case.schema.json).

## How it works

```
 runner ──starts──▶ mock server (127.0.0.1:random)          adapter ──starts──▶ your harness
                    ├ /v1/chat/completions  (scripted)  ◀──────── model calls ───────┤
                    ├ /v1/messages          (scripted)                               │
                    ├ /mcp  tools/list, tools/call      ◀──────── tool calls ────────┤ (or ctx.callTool)
                    ├ /confirm                          ◀──────── approvals ─────────┤ (or ctx.confirm)
                    └ /v1/traces  OTLP/HTTP JSON        ◀──────── spans ─────────────┘ (or ctx.exportSpans)
          recorder: requests, tool executions, confirmations, logs, spans, timing
          assertions ──▶ case result ──▶ requirement status ──▶ level ──▶ reports
```

## Data handling and security

- No network access beyond `127.0.0.1`; no telemetry; no API keys needed or read.
- The API key given to harnesses is a fixed fake (`hc-fake-key-...`). Secrets in cases are fake.
- Reports contain request summaries and failure messages. Secret-like strings in failure
  messages are masked, but review reports before publishing them if your adapter logs real data.
- Case files and OTLP payloads are validated before use. Case files can make the runner start
  processes only through `exec:` adapters you choose on the command line.
- See [SECURITY.md](SECURITY.md).

## Limitations

- The scripted model doesn't reason. The cases test the harness's reaction to fixed model
  behaviour, not how robust a real model is to injection.
- The mock implements a subset of each wire format: Chat Completions (not the OpenAI Responses
  API), Messages, and MCP as single JSON responses (no SSE sessions, no `_meta` requirements of
  the 2026-07-28 revision). Some real SDKs need configuration to fit.
- OpenAI-format tool results have no error flag, so error detection there uses wording
  (spec §3.3).
- OTel checks pin GenAI convention names as of 2026-12-01; the conventions are in Development
  status and may change.
- Timing-based cases (timeouts, cancellation) use generous margins but can be sensitive on
  heavily loaded machines.
- The OWASP mapping covers 5 of 10 risks (LLM01, 02, 05, 06, 10).

## Roadmap

- v0.2: multi-agent handoffs, parallel tool calls, streaming-specific cases (partial tool-call
  JSON), MCP `structuredContent` round-trips, OpenAI Responses API mock.
- Ready-made adapters (separate packages) for popular SDKs, tested in their own CI against
  the mock.
- A Python runner shim for the exec contract.
- Machine-readable spec export (requirements + mapping as JSON) for dashboards.

See [docs/good-first-issues.md](docs/good-first-issues.md) to help.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Spec
changes need a case, a spec entry and an index entry in the same PR.

## Licence

Apache-2.0. Copyright 2026 Anand Mishra.
