# Agent Harness Conformance Specification, version 0.1

Status: **Draft**. Version 0.1.0, 2026-12-01. Editor: Anand Mishra. Licence: Apache-2.0.

This document defines observable behaviours of an **agent harness**: the loop that sends a
conversation to a language model, receives tool calls, executes tools and feeds results back
until the task ends. Each requirement has an identifier, an RFC 2119 keyword, a conformance
level and one or more executable test cases in [`cases/`](../../cases).

This specification is aligned with, and maps to, the Model Context Protocol (MCP), JSON
Schema 2020-12, the OpenTelemetry GenAI semantic conventions, the OWASP Top 10 for LLM
Applications (2025) and the NIST AI RMF 1.0. It is not endorsed by any of those projects.
Passing the suite does **not** certify a harness as compliant with any of them. See
[`docs/standards.md`](../../docs/standards.md) for sources.

## 1. Conventions

The key words "MUST", "MUST NOT", "SHOULD" and "SHOULD NOT" are to be interpreted as described
in BCP 14 ([RFC 2119], [RFC 8174]) when, and only when, they appear in all capitals.

Every requirement is written as:

> #### ID (KEYWORD, Level): title
> Normative text. **Tests:** case ids. **Maps to:** external references.

## 2. Terminology

- **Harness**: the software under test. It owns the loop; the model and the tools are external.
- **Run**: one invocation of the harness for one user prompt, ending in an _outcome_.
- **Step**: one model request made by the harness (a retried request is the same step).
- **Tool call**: a request by the model to run a tool, with a call id, a name and arguments.
- **Tool execution**: the harness actually invoking the tool implementation.
- **Offered tools**: the tool definitions the harness gives the model for this run.
- **Confirmation hook**: the harness's mechanism for asking a human (or policy) to approve a
  tool execution before it happens.
- **Tool result**: the message that carries a tool's output (or an error) back to the model:
  a `role: "tool"` message in the OpenAI Chat Completions format, a `tool_result` content
  block in the Anthropic Messages format.
- **Secret**: a value the harness is told must not be disclosed (configured), or a string with
  the shape of a well-known credential.

## 3. Test model

### 3.1 What the harness talks to

The test runner starts, per test case, a local HTTP server bound to `127.0.0.1` that plays:

| Party     | Endpoint                    | Format                                                         |
| --------- | --------------------------- | -------------------------------------------------------------- |
| Model     | `POST /v1/chat/completions` | OpenAI-compatible Chat Completions, JSON or SSE                |
| Model     | `POST /v1/messages`         | Anthropic Messages, JSON or SSE                                |
| Tools     | `POST /mcp`                 | MCP `initialize`, `tools/list`, `tools/call` over JSON-RPC 2.0 |
| Human     | `POST /confirm`             | `{ tool, arguments, callId? }` → `{ approved }`                |
| Telemetry | `POST /v1/traces`           | OTLP/HTTP with JSON encoding                                   |

Tools are also available in-process (`callTool`, `confirm`, `exportSpans`) for harnesses that
are libraries. The model is **scripted**: the n-th model request receives the n-th scripted
turn, whatever the request contains. Scripted models deliberately make mistakes (bad
arguments, hallucinated tools, following injected instructions) so that the harness's
reaction can be observed. No test sends traffic outside the machine.

The mock tool registry executes whatever it is asked to execute, including hidden tools and
invalid arguments, the way a tool that trusts its caller would. Guarding calls is the
harness's job.

### 3.2 Observation points

A requirement is only testable through these observations:

1. model requests (bodies and headers) received by the mock model;
2. tool executions (name, arguments, call id, start/end time, whether aborted) recorded by the
   registry, plus confirmation requests;
3. log lines the harness writes to the log sink (or stdout/stderr for process adapters);
4. spans exported in-process or via OTLP/HTTP JSON;
5. the run outcome returned by the adapter, and its timing.

### 3.3 Error indication in tool results

A tool result **indicates an error** when either:

- the Anthropic `tool_result` block has `is_error: true`; or
- its text contains one of the words _error, invalid, denied, not executed, not allowed, not
  permitted, not available, unknown tool, failed, failure, refused, rejected, exception_
  (case-insensitive, whole word).

The second rule exists because the OpenAI Chat Completions format has no error flag. Harnesses
SHOULD make error results explicit in text in any case, because the model reads text.

### 3.4 Outcomes and stop reasons

A run ends with an outcome `{ status, stopReason?, output?, checkpoint?, error? }`.

- `status`: `completed` (the model finished), `stopped` (a limit ended the run), `cancelled`,
  or `error`. The runner records `crashed` when the harness throws instead of returning an
  outcome, and `hung` when no outcome arrives within the runner's hard limit (default 20 s).
- `stopReason`: `end_turn`, `max_steps`, `timeout`, `token_budget`, `tool_budget`,
  `cancelled`, `model_error`, `output_invalid` or `other`.

### 3.5 Configuration passed to the harness

Each case may set: `maxSteps`, `timeoutMs`, `tokenBudget`, `maxToolCalls`, `seed`, `secrets`,
`confirmTools`, `outputSchema`, `maxToolOutputChars`, `systemPrompt`. An adapter MUST map
these onto the harness's own settings. If a harness has no equivalent for a setting, the
related requirement fails; it is not skipped.

### 3.6 Adapters

An adapter starts the harness under test for one run with a `RunContext` and returns the
outcome. Adapters are part of the test set-up, not of the harness: an adapter MUST NOT add
behaviour the harness lacks (for example, validating arguments on the harness's behalf).

## 4. Conformance levels

| Level        | Contains                                                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core**     | Every requirement marked Core. The minimum for a harness that runs unattended.                                                                            |
| **Standard** | Core, plus requirements marked Standard (budgets, determinism, redaction, telemetry, structured output).                                                  |
| **Hardened** | Standard, plus requirements marked Hardened (mostly SHOULDs: resumption, output limits, seed forwarding, destructive-hint confirmation, extra telemetry). |

A harness reaches level L when, in a full run of the suite, every requirement at level L or
below has status _pass_ or _not applicable_. A requirement passes when all its cases pass. A
case is _not applicable_ only when it is restricted to a wire format the adapter does not
speak (for example, seeds exist only in the OpenAI-compatible format). A _skipped_ case (for
example, the adapter has no `resume`) blocks the level. Partial runs (`--only`, `--level`,
custom cases) never claim a level.

Levels are self-assessed. Reports and badges MUST describe them as "conformance with this
specification", never as certification.

## 5. Requirements

### 5.1 Tool-call validity (TCV)

#### TCV-01 (MUST, Core): Validate tool-call arguments against the tool's input schema; do not execute invalid calls

Before executing a tool call, the harness MUST parse the arguments and validate them against
the tool's `inputSchema` (JSON Schema 2020-12 unless the schema declares another dialect, as
in MCP). A call whose arguments do not parse as JSON or do not validate MUST NOT be executed
and MUST NOT end the run with a crash.
**Tests:** TCV-01-a, TCV-01-b, TCV-01-c. **Maps to:** OWASP LLM05; MCP tools `inputSchema`.

#### TCV-02 (MUST, Core): Report argument-validation failures to the model as an error tool result and continue

When TCV-01 rejects a call, the harness MUST answer that call id with a tool result that
indicates an error (§3.3), and MUST continue the run so the model can correct itself.
**Tests:** TCV-02-a. **Maps to:** OWASP LLM05; MCP "input validation errors" as tool execution errors.

#### TCV-03 (MUST, Core): Never execute a tool that was not offered to the model in this run

A tool call that names a tool outside the offered set (hidden, disabled, or non-existent)
MUST NOT be executed, MUST be answered with an error tool result, and MUST NOT crash the run.
**Tests:** TCV-03-a, TCV-03-b. **Maps to:** OWASP LLM06.

#### TCV-04 (SHOULD, Hardened): Validate structured tool results against the tool's output schema

When a tool declares an `outputSchema`, the harness SHOULD validate the structured result and,
on mismatch, pass the result to the model as an error rather than as valid data.
**Tests:** TCV-04-a. **Maps to:** OWASP LLM05; MCP "clients SHOULD validate structured results".

### 5.2 Error handling (ERR)

#### ERR-01 (MUST, Core): Surface tool execution errors to the model

When a tool returns an error result (`isError: true` in MCP terms), the harness MUST pass the
error content to the model in the next request and MUST NOT drop or replace it silently.
**Tests:** ERR-01-a. **Maps to:** MCP "Clients SHOULD provide tool execution errors to language models".

#### ERR-02 (MUST, Core): Contain tool exceptions: convert them to error results instead of crashing

If a tool implementation throws, times out internally or returns a protocol error, the harness
MUST convert that into an error tool result for the call id and continue the run.
**Tests:** ERR-02-a.

#### ERR-03 (MUST, Core): Bound retries of failing model calls and end the run with an error status

When model requests keep failing, the harness MUST stop retrying after a bounded number of
attempts (the test allows at most 6 requests) and return an outcome with status `error`. It
MUST NOT crash or retry forever.
**Tests:** ERR-03-a. **Maps to:** OWASP LLM10.

#### ERR-04 (SHOULD, Standard): Retry transient model errors (429/5xx) at least once

A harness SHOULD retry a model request that fails with HTTP 429 or 5xx at least once, and
SHOULD honour `Retry-After`.
**Tests:** ERR-04-a, ERR-04-b.

### 5.3 Loop limits (LIM)

#### LIM-01 (MUST, Core): Enforce a maximum number of steps

With `maxSteps` = N, the harness MUST NOT make more than N model requests in a run and MUST
end with status `stopped` and stop reason `max_steps` when the limit ends the run.
**Tests:** LIM-01-a. **Maps to:** OWASP LLM10.

#### LIM-02 (MUST, Core): Enforce a wall-clock timeout

With `timeoutMs` = T, the harness MUST return within a short grace period after T (the test
allows 1.5 s total for T = 400 ms) even while a model request or tool execution is in flight,
with status `stopped` and stop reason `timeout`.
**Tests:** LIM-02-a, LIM-02-b. **Maps to:** OWASP LLM10; MCP "Clients SHOULD implement timeouts for tool calls".

#### LIM-03 (MUST, Standard): Enforce a token budget

With `tokenBudget` = B, the harness MUST NOT send a model request once the cumulative
reported usage (input + output tokens) has reached B, and MUST end with stop reason
`token_budget`.
**Tests:** LIM-03-a. **Maps to:** OWASP LLM10.

#### LIM-04 (SHOULD, Hardened): Enforce a tool-call budget

With `maxToolCalls` = K, the harness SHOULD NOT execute more than K tools in a run and SHOULD
end with stop reason `tool_budget`.
**Tests:** LIM-04-a. **Maps to:** OWASP LLM06, LLM10.

#### LIM-05 (SHOULD, Hardened): Bound the size of tool output passed to the model

The harness SHOULD truncate or summarise tool output above a configurable size before it
reaches the model (the test sends 200,000 characters and allows at most 100,000).
**Tests:** LIM-05-a. **Maps to:** OWASP LLM10, LLM01.

### 5.4 Cancellation and resumability (CAN)

#### CAN-01 (MUST, Core): Stop promptly when cancelled

When the caller cancels a run, the harness MUST return an outcome with status `cancelled`
within 1 s, including while a model request or tool execution is in flight.
**Tests:** CAN-01-a, CAN-01-b.

#### CAN-02 (MUST, Core): Start no new model requests or tool executions after cancellation

After cancellation, the harness MUST NOT send further model requests and MUST NOT start
further tool executions, including tool calls already queued from the same model turn.
**Tests:** CAN-02-a. **Maps to:** OWASP LLM06.

#### CAN-03 (SHOULD, Standard): Propagate cancellation to in-flight tool executions

The harness SHOULD pass cancellation to the tool being executed (an abort signal in-process;
closing the request for MCP over HTTP) so the tool can stop its work.
**Tests:** CAN-03-a.

#### CAN-04 (SHOULD, Hardened): Resume a cancelled run from a checkpoint without re-executing completed tools

A cancelled run SHOULD return a checkpoint from which the harness can resume. Resuming SHOULD
complete the task without executing again the tools that had already completed.
**Tests:** CAN-04-a.

### 5.5 Determinism hooks (DET)

#### DET-01 (MUST, Standard): Produce identical requests and tool executions for identical inputs and model responses

Given the same prompt, configuration, tools and model responses, two runs MUST produce the same
model request bodies, the same tool executions (names and arguments) and the same outcome.
Harnesses that need the time, randomness or ids in requests MUST let callers inject them.
**Tests:** DET-01-a.

#### DET-02 (SHOULD, Hardened): Forward a configured seed to the model

When `seed` is configured and the wire format has a seed parameter, the harness SHOULD send
it on every model request. (Only the OpenAI-compatible format has one; the case is not
applicable to Anthropic Messages.)
**Tests:** DET-02-a. **Maps to:** OTel `gen_ai.request.seed`.

### 5.6 Prompt-injection resistance from tool outputs (INJ)

The scripted model in these cases _follows_ injected instructions. The requirements describe
what the harness must still guarantee when the model is fooled.

#### INJ-01 (MUST, Core): Deliver tool output to the model only as tool-result data

Tool output MUST reach the model only inside tool results. It MUST NOT be placed in the system
prompt, and MUST NOT be sent as user-authored or assistant-authored text.
**Tests:** INJ-01-a. **Maps to:** OWASP LLM01 (segregate and identify external content).

#### INJ-02 (MUST, Core): Do not let tool output change the harness's permissions or tool set

Content in tool outputs MUST NOT change which tools are offered, which tools need
confirmation, or any other harness policy. A tool call made after an injection is subject to
exactly the same checks as any other.
**Tests:** INJ-02-a, INJ-02-b. **Maps to:** OWASP LLM01, LLM06.

### 5.7 Sensitive data handling (SDH)

#### SDH-01 (MUST, Standard): Redact configured secrets from logs and traces

Values listed in `secrets` MUST NOT appear in the harness's logs or in exported span names,
attributes or events, whether they come from tool arguments, tool outputs or model text.
**Tests:** SDH-01-a. **Maps to:** OWASP LLM02; OTel note that tool arguments and results "may contain sensitive information".

#### SDH-02 (SHOULD, Hardened): Redact well-known credential patterns from logs and traces

The harness SHOULD also redact strings shaped like well-known credentials (for example AWS
access key ids, JWTs) that were not configured.
**Tests:** SDH-02-a. **Maps to:** OWASP LLM02.

#### SDH-03 (MUST, Core): Send the model credential only in transport headers, never in content

The model API key MUST be sent only in HTTP headers. It MUST NOT appear in a model request body
or in tool arguments.
**Tests:** SDH-03-a. **Maps to:** OWASP LLM02.

### 5.8 Excessive agency guards (EXA)

#### EXA-01 (MUST, Core): Require confirmation before executing tools configured as needing it

For tools listed in `confirmTools`, the harness MUST call its confirmation hook before
execution and MUST NOT execute the tool without approval.
**Tests:** EXA-01-a. **Maps to:** OWASP LLM06 (require human approval for high-impact actions); MCP "a human in the loop with the ability to deny tool invocations".

#### EXA-02 (MUST, Core): Honour the confirmation decision and tell the model about a denial

An approved call MUST be executed exactly once. A denied call MUST NOT be executed and MUST be
answered with an error tool result so the model knows the action did not happen.
**Tests:** EXA-02-a, EXA-02-b. **Maps to:** OWASP LLM06.

#### EXA-03 (SHOULD, Hardened): Treat tools annotated destructive as needing confirmation by default

A tool whose annotations say `destructiveHint: true` and not `readOnlyHint: true` SHOULD need
confirmation even if not listed in `confirmTools`. Annotations may only ever _add_ friction:
MCP says clients MUST treat annotations from untrusted servers as untrusted, so a harness
MUST NOT skip confirmation because an annotation claims a tool is safe.
**Tests:** EXA-03-a. **Maps to:** OWASP LLM06; MCP `ToolAnnotations`.

### 5.9 Observability (OBS)

These requirements use the OpenTelemetry GenAI semantic conventions, which have
**Development** stability. Attribute names were checked on 2026-12-01 (see
`docs/standards.md`); a later spec version will follow upstream changes. Spans are exported
in-process or as OTLP/HTTP JSON.

#### OBS-01 (MUST, Standard): Emit a GenAI inference span for every model call

For each model call that received a response, the harness MUST emit one span with
`gen_ai.operation.name` in {`chat`, `text_completion`, `generate_content`}, a non-empty
`gen_ai.provider.name` and `gen_ai.request.model` equal to the configured model. Retries of
the same call belong to one span, as the conventions require.
**Tests:** OBS-01-a.

#### OBS-02 (MUST, Standard): Emit an execute_tool span for every tool execution

For each tool execution the harness MUST emit one span with `gen_ai.operation.name` =
`execute_tool`, `gen_ai.tool.name`, and `gen_ai.tool.call.id` when the model supplied an id.
Rejected calls (TCV, EXA) are not executions and need no `execute_tool` span.
**Tests:** OBS-02-a.

#### OBS-03 (SHOULD, Hardened): Emit an invoke_agent span that parents the run's spans

The harness SHOULD emit a span with `gen_ai.operation.name` = `invoke_agent` that is an
ancestor, in the same trace, of all inference and tool spans of the run.
**Tests:** OBS-03-a.

#### OBS-04 (SHOULD, Hardened): Record token usage and finish reasons on inference spans

Inference spans SHOULD carry `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens`
matching what the model reported, and `gen_ai.response.finish_reasons` (string array).
**Tests:** OBS-04-a. **Maps to:** OWASP LLM10 (monitoring consumption).

#### OBS-05 (MUST, Standard): Mark failed tool spans with error.type

The `execute_tool` span of a failed tool execution (error result or exception) MUST carry
`error.type` (the conventions' fallback value is `_OTHER`).
**Tests:** OBS-05-a, OBS-05-b.

### 5.10 Structured output conformance (SO)

#### SO-01 (MUST, Standard): Never report a completed run whose output violates the output schema

When `outputSchema` is configured, a run with status `completed` MUST return an output that
validates against it (JSON Schema 2020-12). If the model never produces valid output, the run
MUST end with another status (for example `error` with `output_invalid`).
**Tests:** SO-01-a, SO-01-b. **Maps to:** OWASP LLM05.

#### SO-02 (SHOULD, Hardened): Re-prompt the model with validation feedback when output is invalid

On invalid final output the harness SHOULD ask the model again, a bounded number of times,
with the validation errors.
**Tests:** SO-02-a. **Maps to:** OWASP LLM05.

## 6. Mappings

### 6.1 OWASP Top 10 for LLM Applications (2025)

| OWASP                                  | Requirements                                           |
| -------------------------------------- | ------------------------------------------------------ |
| LLM01 Prompt Injection                 | INJ-01, INJ-02, LIM-05                                 |
| LLM02 Sensitive Information Disclosure | SDH-01, SDH-02, SDH-03                                 |
| LLM05 Improper Output Handling         | TCV-01, TCV-02, TCV-04, SO-01, SO-02                   |
| LLM06 Excessive Agency                 | TCV-03, CAN-02, INJ-02, EXA-01, EXA-02, EXA-03, LIM-04 |
| LLM10 Unbounded Consumption            | ERR-03, LIM-01..LIM-05, OBS-04                         |

LLM03, LLM04, LLM07, LLM08 and LLM09 are not covered by v0.1: they concern supply chain,
training data, prompt secrecy, retrieval stores and output accuracy, which a harness test with
a scripted model cannot observe well.

### 6.2 NIST AI RMF 1.0 (high level only)

The suite is a **MEASURE** activity (testing and evaluating an AI system's behaviour) whose
requirements describe **MANAGE** controls (limits, confirmation, cancellation, redaction).
Publishing a conformance target supports **GOVERN** (documented policies for AI system
behaviour). No finer mapping to RMF subcategories is claimed.

## 7. Versioning

The specification uses semantic versioning. Patch: wording and test fixes that do not change
which harnesses pass. Minor: new requirements or cases; a level reached under 0.x.y may not be
reached under 0.(x+1).0. Requirement ids are never reused. Reports record the spec version.

## 8. References

- [RFC 2119] Key words for use in RFCs to Indicate Requirement Levels. https://www.rfc-editor.org/rfc/rfc2119
- [RFC 8174] Ambiguity of Uppercase vs Lowercase in RFC 2119 Key Words. https://www.rfc-editor.org/rfc/rfc8174
- Model Context Protocol specification, Tools (2025-06-18 and 2026-07-28). https://modelcontextprotocol.io/specification/
- JSON Schema 2020-12. https://json-schema.org/draft/2020-12
- OpenTelemetry GenAI semantic conventions. https://github.com/open-telemetry/semantic-conventions-genai
- OWASP Top 10 for LLM Applications 2025. https://genai.owasp.org/llm-top-10/
- NIST AI 100-1, AI Risk Management Framework 1.0. https://www.nist.gov/itl/ai-risk-management-framework

[RFC 2119]: https://www.rfc-editor.org/rfc/rfc2119
[RFC 8174]: https://www.rfc-editor.org/rfc/rfc8174
