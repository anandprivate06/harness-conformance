# Good first issues

Each item is scoped for a first contribution. Comment on the issue (once it is filed) before
starting so two people don't pick the same one. Run `npm run lint && npm run typecheck && npm test`
before opening a PR.

### 1. `--json` output for `list`

**Context:** `harness-conformance list` prints text. Tools and dashboards want the requirement
index and cases as JSON.
**Acceptance:** `list --json` prints `{ specVersion, requirements: [...], cases: [{ id, requirement, title }] }`; test in `test/exec-cli.test.ts`.
**Pointers:** `src/cli.ts` (`cmdList`), `src/spec/requirements.ts`.

### 2. Validate assertion targets in case files

**Context:** a case can assert `toolExecuted: { name: typo }` for a tool it never defines, and
the case then silently tests nothing.
**Acceptance:** `validateCaseFile` rejects `toolExecuted`, `toolAborted` and `confirmationRequested` names that are not in the case's `tools` (except intentionally hallucinated names, which can be marked with `allowUnknown: true`, or by also checking script tool-call names). Tests for both paths.
**Pointers:** `src/cases/load.ts`, `schema/case.schema.json`, `test/cases.test.ts`.

### 3. Case: unicode and very long tool names

**Context:** TCV-03 covers unknown names but not names with spaces or over 128 characters, which MCP says SHOULD NOT exist.
**Acceptance:** a new `TCV-03-c` case where the model calls a 200-character tool name; reference passes; naive result recorded in `test/conformance-naive.test.ts`; spec **Tests:** line updated.
**Pointers:** `cases/01-tool-call-validity.yaml`, `spec/v0.1/spec.md`.

### 4. Retry-After as an HTTP date

**Context:** the mock only sends `Retry-After` in seconds. RFC 9110 also allows an HTTP date.
**Acceptance:** a new `httpError.retryAfterDateOffsetSeconds` option makes the mock send `Retry-After` as an HTTP date that many seconds ahead; unit test in `test/mock-server.test.ts`.
**Pointers:** `src/mock/server.ts` (`handleModel`), `src/cases/types.ts`, schema.

### 5. Show durations per case in the Markdown summary

**Context:** slow cases are hard to spot.
**Acceptance:** a "Slowest cases" section listing the five slowest cases with their duration; test in `test/reports.test.ts`.
**Pointers:** `src/report/reports.ts` (`toMarkdown`).

### 6. `--format both` for dual-format adapters

**Context:** an adapter that speaks both formats is only exercised in its preferred one.
**Acceptance:** `--format both` runs each case once per supported format and reports case ids as `TCV-01-a[openai]`; levels require both to pass.
**Pointers:** `src/runner/run-suite.ts`, `src/runner/run-case.ts` (`pickFormat`), `src/cli.ts`.

### 7. More credential patterns for the reference redactor

**Context:** `CREDENTIAL_PATTERNS` covers AWS, GitHub, `sk-` keys, Slack, Google, PEM, JWT, Bearer.
**Acceptance:** add at least Stripe-style (`sk_live_`/`rk_live_`) and Azure storage connection strings, each with a positive and a negative unit test. Use clearly fake values.
**Pointers:** `src/harnesses/reference/redact.ts`, `test/redact.test.ts`.

### 8. Markdown report: link requirement ids to the spec

**Context:** report readers have to search the spec by hand.
**Acceptance:** requirement ids in `summary.md` link to `spec/v0.1/spec.md#<anchor>`, with a `--spec-url` option for a hosted copy.
**Pointers:** `src/report/reports.ts`, `src/cli.ts`.

### 9. Record the stop reason in JUnit properties

**Context:** CI systems show JUnit `system-out`; the outcome is currently only in JSON.
**Acceptance:** each `<testcase>` gets `<system-out>` with status, stop reason and error (escaped); test asserts it.
**Pointers:** `src/report/reports.ts` (`toJUnit`).

### 10. Python example for the exec contract

**Context:** the exec contract is language-neutral but only has a Node example.
**Acceptance:** `examples/exec-python/harness.py` (standard library only) implementing a minimal loop against `HC_MODEL_BASE_URL` (OpenAI format) and MCP at `HC_MCP_URL`, plus a README showing the command and its expected results. Not run in CI unless Python is available (skip gracefully).
**Pointers:** `docs/adapter-guide.md` ("The exec contract"), `src/harnesses/reference/cli.ts`.

### 11. Warn when an adapter emits no logs at all

**Context:** SDH cases pass trivially for a harness that logs nothing. That's not a failure, but it should be visible.
**Acceptance:** the runner adds a note to `CaseResult` (`notes: string[]`) when an SDH case saw zero log lines and zero spans; Markdown shows notes.
**Pointers:** `src/runner/run-case.ts`, `src/report/reports.ts`.

### 12. `validate` should check JSON Schemas inside cases

**Context:** a typo in a tool's `inputSchema` (e.g. `"type": "strng"`) is only found when a harness compiles it.
**Acceptance:** `validateCaseFile` compiles every `inputSchema`, `outputSchema` and `config.outputSchema` with the 2020-12 validator and reports the case id on failure.
**Pointers:** `src/cases/load.ts`, `src/jsonschema.ts`.

### 13. OTLP: accept gzip-encoded JSON

**Context:** some OTel exporters gzip request bodies (`Content-Encoding: gzip`).
**Acceptance:** `/v1/traces` decompresses gzip bodies (Node `zlib`), with the body size limit applied after decompression; test included.
**Pointers:** `src/mock/server.ts` (`readBody`, `handleOtlp`).
