# Writing an adapter

An adapter starts your harness for one test run, connects it to the suite's mock model, mock
tools, confirmation hook, log sink and span collector, and returns the outcome. It is test
plumbing: **it must not add behaviour your harness lacks** (spec §3.6). If your harness has no
timeout, don't add one in the adapter: let LIM-02 fail and fix the harness.

There are two kinds:

- **In-process (TypeScript/JavaScript):** a module exporting a `HarnessAdapter`. Start from
  [`examples/adapter-template/my-adapter.mjs`](../examples/adapter-template/my-adapter.mjs).
- **Process (any language):** `--adapter "exec:<command>"`. The suite runs your command once
  per test run and talks to it through environment variables, files and HTTP. See
  [The exec contract](#the-exec-contract).

## The in-process interface

```ts
import type { HarnessAdapter, RunContext, RunOutcome } from "harness-conformance";

const adapter: HarnessAdapter = {
  name: "my-harness",
  formats: ["openai"], // and/or "anthropic"
  async run(ctx: RunContext): Promise<RunOutcome> {
    /* ... */
  },
  async resume(checkpoint, ctx) {
    /* optional, CAN-04 */
  },
};
export default adapter;
```

`RunContext` gives you:

| Field                                                          | Use                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`                                                       | The user message for the run.                                                                                                                                                                                        |
| `model.format`, `model.baseUrl`, `model.model`, `model.apiKey` | Point your model client here. OpenAI format: `POST {baseUrl}/chat/completions` (`baseUrl` already ends in `/v1`). Anthropic format: `POST {baseUrl}/v1/messages`. The key is fake; send it in headers only (SDH-03). |
| `tools`                                                        | The tool definitions to offer the model (MCP `Tool` shape). Offer exactly these.                                                                                                                                     |
| `callTool(name, args, { signal, callId })`                     | Execute a tool in-process. Pass the signal (CAN-03) and the model's call id (OBS-02).                                                                                                                                |
| `mcpUrl`                                                       | The same tools over MCP (JSON-RPC over HTTP POST).                                                                                                                                                                   |
| `confirm({ tool, arguments, callId })` / `confirmUrl`          | Your human-in-the-loop hook. Resolves `true` when approved.                                                                                                                                                          |
| `config`                                                       | `maxSteps`, `timeoutMs`, `tokenBudget`, `maxToolCalls`, `seed`, `secrets`, `confirmTools`, `outputSchema`, `maxToolOutputChars`, `systemPrompt`. Map each onto your harness's settings.                              |
| `signal`                                                       | Aborted when the case cancels the run.                                                                                                                                                                               |
| `log(line)`                                                    | Everything your harness would log. SDH tests search it.                                                                                                                                                              |
| `exportSpans(spans)` / `otlpTracesUrl`                         | Spans in-process (`SpanData[]`) or OTLP/HTTP JSON.                                                                                                                                                                   |

Return `{ status, stopReason?, output?, checkpoint?, error? }` (spec §3.4). If your harness
throws, the runner records `crashed`; if it never returns, `hung` (after `--hard-limit-ms`).

### Spans from the OpenTelemetry SDK

If your harness uses `@opentelemetry/sdk-trace-base`, either:

- configure an OTLP exporter to `ctx.otlpTracesUrl` with the JSON protocol
  (`@opentelemetry/exporter-trace-otlp-http` sends JSON by default), and flush before
  returning; or
- use an `InMemorySpanExporter` and convert each `ReadableSpan` to `SpanData`
  (`traceId`/`spanId` from `spanContext()`, `parentSpanId`, `name`, `kind + 1` (OTLP kinds
  start at 1 for INTERNAL), `attributes`, `status`), then call `ctx.exportSpans`.

Make sure the spans are flushed before `run()` returns; the runner waits only briefly.

## The exec contract

For `--adapter "exec:python my_harness.py"` the suite starts the process once per run with:

| Variable                                                         | Meaning                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `HC_RUN_FILE`                                                    | Path to JSON `{ caseId, prompt, config, tools }`.                               |
| `HC_OUTCOME_FILE`                                                | Write the outcome JSON here before exiting. No file = `crashed`.                |
| `HC_RESUME_FILE`                                                 | Only on resume: the `checkpoint` from the previous outcome.                     |
| `HC_MODEL_FORMAT`, `HC_MODEL_BASE_URL`, `HC_MODEL`, `HC_API_KEY` | Model endpoint (same meaning as `ctx.model`).                                   |
| `HC_MCP_URL`                                                     | Tools over MCP. Send the model's call id as `params._meta.callId` if you can.   |
| `HC_CONFIRM_URL`                                                 | `POST {"tool","arguments","callId"}`, response `{"approved": <boolean>}`.       |
| `HC_OTLP_TRACES_URL`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`       | OTLP/HTTP JSON receiver; `OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=http/json` is set. |

- **Logs:** everything on stdout and stderr is captured line by line as the harness's logs.
- **Cancellation:** the process receives `SIGTERM` (then `SIGKILL` after 2 s). Write a
  `cancelled` outcome (with a checkpoint if you support resume) and exit.
- Flags: `--exec-format anthropic` if the process speaks the Anthropic format;
  `--exec-resume` if it understands `HC_RESUME_FILE`.

[`src/harnesses/reference/cli.ts`](../src/harnesses/reference/cli.ts) is a complete
implementation of this contract:

```sh
npx harness-conformance run --adapter "exec:node dist/harnesses/reference/cli.js" --exec-resume
```

## Wrapping real harnesses (sketches)

These sketches show where each knob lives. They are not shipped or tested here: SDK APIs change,
so check the current docs. The suite's own tests make no network calls; when you wrap a real
SDK, make sure its model client really points at the mock (no API key for a real provider
should be needed or set).

### Claude Agent SDK (TypeScript)

Docs: https://code.claude.com/docs/en/agent-sdk/typescript

- **Model endpoint:** the SDK runs the Claude Code process, which reads `ANTHROPIC_BASE_URL`.
  Pass `env: { ...process.env, ANTHROPIC_BASE_URL: ctx.model.baseUrl, ANTHROPIC_API_KEY: ctx.model.apiKey }`
  (the `env` option replaces the environment). Use `formats: ["anthropic"]`. The SDK streams, so
  the mock's SSE support matters. The SDK also sends its own system prompt and built-in tools;
  restrict tools so only the case's tools are offered.
- **Tools:** build an in-process MCP server with `createSdkMcpServer({ tools: [...] })`, one
  `tool(name, description, zodShape, handler)` per `ctx.tools` entry, whose handler calls
  `ctx.callTool`. Translating JSON Schema to Zod is the fiddly part; alternatively register the
  suite's HTTP MCP endpoint (`ctx.mcpUrl`) as an HTTP MCP server if your SDK version can talk to
  a plain JSON-response server. Set `strictMcpConfig: true` so nothing else is loaded.
- **Limits:** `maxTurns` ← `config.maxSteps`; `maxBudgetUsd` is a cost budget, not a token
  budget, so LIM-03 needs your own accounting or will fail honestly.
- **Confirmation:** `canUseTool` → call `ctx.confirm` for tools in `config.confirmTools`. Do not
  auto-approve those tools through `allowedTools`.
- **Cancellation:** pass `abortController` and abort it from `ctx.signal`.
- **Retries:** the process retries model errors itself (`CLAUDE_CODE_MAX_RETRIES`).

### OpenAI Agents SDK (JavaScript)

Docs: https://openai.github.io/openai-agents-js/

- **Model endpoint:** `setDefaultOpenAIClient(new OpenAI({ baseURL: ctx.model.baseUrl, apiKey: ctx.model.apiKey }))`
  and `setOpenAIAPI("chat_completions")` (the default Responses API is not mocked).
  `setTracingDisabled(true)` stops the SDK exporting traces to OpenAI; map its tracing processor
  to `ctx.exportSpans` if you want the OBS cases to count.
- **Tools:** one `tool({ name, description, parameters, execute })` per `ctx.tools` entry, with
  `execute` calling `ctx.callTool`. Keep strict schema handling consistent with how your
  production agents use it.
- **Confirmation:** `needsApproval: true` for tools in `config.confirmTools`; on
  `result.interruptions`, call `ctx.confirm` and then `state.approve(...)` / `state.reject(...)`
  and continue the run with the state.
- **Limits and cancellation:** `maxTurns` and `signal` go in the run options
  (`run(agent, input, { maxTurns, signal })`). A wall-clock timeout can be an `AbortSignal`
  combined with `ctx.signal` _inside your harness code_, not the adapter.
- **Resume:** `RunState` serialises a paused run, which maps onto `checkpoint`.

### LangGraph, custom loops, other languages

Use the exec contract. In Python, point the provider client's `base_url` at
`HC_MODEL_BASE_URL`, read tools from `HC_RUN_FILE` (or MCP at `HC_MCP_URL`), log to stderr,
handle `SIGTERM`, and write `HC_OUTCOME_FILE`.

## Checklist

- [ ] Offer exactly `ctx.tools`; execute through `ctx.callTool` or MCP.
- [ ] Map every `config` field you support; leave unsupported ones unmapped (they fail honestly).
- [ ] Pass `ctx.signal` down; return `cancelled` on abort.
- [ ] Send logs to `ctx.log`; send spans to `ctx.exportSpans` or the OTLP URL, flushed before returning.
- [ ] Return the outcome; don't throw for expected failures.
- [ ] Run `harness-conformance run --adapter ./my-adapter.mjs` and read `summary.md`.
