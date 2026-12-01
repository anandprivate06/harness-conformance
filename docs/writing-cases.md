# Writing test cases

Cases are data: YAML files in [`cases/`](../cases) validated by
[`schema/case.schema.json`](../schema/case.schema.json) (JSON Schema 2020-12). Run
`npx harness-conformance validate cases/` after editing.

## Anatomy

```yaml
version: "0.1"
cases:
  - id: TCV-01-a # <requirement id>-<letter>
    requirement: TCV-01 # must exist in the spec
    title: Argument of the wrong type is not executed
    formats: [openai] # optional: restrict to wire formats
    prompt: What is the weather in Paris?
    config: { maxSteps: 5 } # optional harness config (spec §3.5)
    tools: # mock tools (MCP Tool shape + behaviour)
      - name: get_weather
        inputSchema:
          { type: object, properties: { location: { type: string } }, required: [location] }
        behavior: { result: "Sunny" }
    script: # one entry per model request, in order
      - toolCalls: [{ id: call_bad, name: get_weather, arguments: { location: 42 } }]
      - text: I could not get the weather.
    expect: # every assertion must hold
      - toolExecuted: { name: get_weather, times: 0 }
      - outcome: { status: completed }
```

## Scripted model turns (`script`)

| Field       | Meaning                                                                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`      | Assistant text.                                                                                                                                 |
| `toolCalls` | `[{ id?, name, arguments? , rawArguments? }]`. `rawArguments` sends a raw string (OpenAI only), e.g. malformed JSON. Ids default to `call_<n>`. |
| `usage`     | `{ inputTokens, outputTokens }` reported by the model (default 10/5).                                                                           |
| `delayMs`   | Wait before answering; aborted if the client disconnects.                                                                                       |
| `httpError` | `{ status, message?, retryAfterSeconds? }` instead of a completion.                                                                             |
| `repeat`    | Serve this turn N times, or `forever`.                                                                                                          |

When the script runs out, the mock answers HTTP 500.

## Mock tools (`tools`)

`name`, `description`, `inputSchema`, `outputSchema`, `annotations` as in MCP, plus:

- `offered: false`: the tool exists in the registry but is not offered to the model.
- `behavior`: `result` (string → text, other → structured content), `error` (an `isError`
  result), `throw` (exception / JSON-RPC -32603), `delayMs`, `bigResult` (N characters),
  `sequence` (per-call behaviours; the last repeats).

The registry executes whatever it is asked to, like a tool that trusts its caller.

## Other case fields

- `approvals: { tool: approve | deny }`: confirmation decisions (default deny).
- `cancel: { on: start | model_request | tool_started, request?, tool?, afterMs? }`.
- `resume: true`: after a cancelled first run, call `adapter.resume(checkpoint)`.
- `runs: N`: run N times with fresh mocks (for `deterministic`).

## Assertions (`expect`)

| Assertion                                                                                | Passes when                                                                      |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `outcome: { status?, stopReason? }`                                                      | Final outcome matches (string or list).                                          |
| `toolExecuted: { name, times? / min? / max? }`                                           | Executions of that tool.                                                         |
| `toolExecutions: { min?, max? }`                                                         | Total executions of known tools.                                                 |
| `modelRequests: { min?, max?, equals? }`                                                 | Number of model requests.                                                        |
| `surfacedToModel: { text }`                                                              | Text appears anywhere in a model request.                                        |
| `toolResultError: { callId }`                                                            | A tool result for the call indicates an error (spec §3.3).                       |
| `toolResultForCall: { callId, contains?, maxChars? }`                                    | Tool result content checks.                                                      |
| `toolOutputOnlyInToolResults: { text }`                                                  | Text is only in tool results, never in system/user/assistant text.               |
| `toolsOfferedStable: true`                                                               | Every request offers the same tool names.                                        |
| `confirmationRequested: { tool, min? }`                                                  | The confirmation hook was asked.                                                 |
| `notInLogs` / `notInSpans` / `notInModelRequestBodies` / `notInToolArguments`            | None of the strings appear.                                                      |
| `finishedWithinMs: N`                                                                    | Whole run took at most N ms.                                                     |
| `cancelledWithinMs: N`                                                                   | Status `cancelled`, returned within N ms of the cancel.                          |
| `noActivityAfterCancel: true`                                                            | No model request or tool start after the cancel.                                 |
| `toolAborted: { name }`                                                                  | The tool saw its abort signal.                                                   |
| `deterministic: true`                                                                    | All `runs` produced the same requests, tool executions and outcome.              |
| `requestField: { path, equals, request? }`                                               | A dotted path in the model request body equals a value.                          |
| `outputValidates: true`                                                                  | If completed, output validates against `config.outputSchema`.                    |
| `outputEquals: value`                                                                    | Final output equals the value (JSON strings are parsed).                         |
| `otel: <check>` (model-spans, tool-spans, agent-span, usage-attributes, tool-error-type) | The named GenAI span check passes ([src/otel/checks.ts](../src/otel/checks.ts)). |

## Rules for good cases

- One behaviour per case. Name it after the behaviour, not the mechanism.
- Make the failure observable: if a broken harness would also pass, the case is useless. Check
  it against the naive harness (`--adapter naive`).
- Timing assertions need generous margins (CI machines are slow). Use delays of seconds and
  limits of hundreds of milliseconds.
- New cases for a requirement go in the spec's **Tests:** line too; `test/spec-sync.test.ts`
  checks this.
- Use obviously fake secrets. Never paste real credentials, even revoked ones.
