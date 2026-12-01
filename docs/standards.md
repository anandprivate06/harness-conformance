# Standards this suite is aligned with

harness-conformance is an independent project. It **maps to** and is **aligned with** the
standards below. It is not endorsed by their authors, and passing it does not make a harness
compliant with or certified against any of them. All sources were read on **2026-12-01**.
Some of them (MCP, OTel GenAI) change often; check the current versions.

## Model Context Protocol (MCP): tools

Sources:

- Tools, version 2025-06-18: https://modelcontextprotocol.io/specification/2025-06-18/server/tools
- Tools, latest (2026-07-28 at the time of reading): https://modelcontextprotocol.io/specification/latest/server/tools
- Schema reference: https://modelcontextprotocol.io/specification/2026-07-28/schema

What we use:

| MCP text                                                                                                                                                            | Where it shows up here                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A tool has `name`, `description`, `inputSchema`, optional `outputSchema` and `annotations`                                                                          | Case `tools` use exactly this shape (`ToolSpec`).                                                                                             |
| `inputSchema`/`outputSchema` default to JSON Schema 2020-12 when there is no `$schema` (latest version)                                                             | TCV-01, TCV-04 validate with a 2020-12 validator.                                                                                             |
| Two error mechanisms: protocol errors (JSON-RPC, e.g. `-32602` for an unknown tool) and tool execution errors (`isError: true`)                                     | The mock MCP endpoint returns `-32602` for unknown tools, `-32603` when a tool throws, and `isError` results for tool errors. ERR-01, ERR-02. |
| Input validation errors are tool execution errors "that language models can use to self-correct"; "Clients SHOULD provide tool execution errors to language models" | TCV-02, ERR-01.                                                                                                                               |
| "Clients SHOULD validate structured results against this schema"                                                                                                    | TCV-04.                                                                                                                                       |
| "there SHOULD always be a human in the loop with the ability to deny tool invocations"; "Prompt for user confirmation on sensitive operations"                      | EXA-01, EXA-02.                                                                                                                               |
| "clients MUST consider tool annotations to be untrusted unless they come from trusted servers"; `ToolAnnotations` (`readOnlyHint`, `destructiveHint`, ...)          | EXA-03 lets annotations only _add_ confirmation, never remove it.                                                                             |
| "Implement timeouts for tool calls"                                                                                                                                 | LIM-02.                                                                                                                                       |

The mock speaks a subset of MCP: one JSON-RPC request per HTTP POST with a JSON response
(`initialize`, `ping`, `tools/list`, `tools/call`, notifications). It does not implement SSE
streams, sessions, `_meta` request metadata required by the 2026-07-28 version, or
`resultType`. Real MCP clients that insist on those features may need the in-process tool hook
instead (see the adapter guide).

## JSON Schema 2020-12

Source: https://json-schema.org/draft/2020-12 (meta-schema
`https://json-schema.org/draft/2020-12/schema`; Core: draft-bhutton-json-schema-01;
Validation: draft-bhutton-json-schema-validation-01).

- The case file format is itself a 2020-12 schema: [`schema/case.schema.json`](../schema/case.schema.json).
- Tool `inputSchema`/`outputSchema` and the run `outputSchema` are validated with Ajv's 2020-12
  mode (`ajv/dist/2020`). Format assertions are off (2020-12 treats `format` as an annotation by
  default).

## OpenTelemetry GenAI semantic conventions

Sources:

- Repository (the conventions moved here from the main semantic-conventions repo): https://github.com/open-telemetry/semantic-conventions-genai
- Client inference spans: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md
- Execute tool spans: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md
- Agent spans: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md
- OTLP JSON encoding: https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding

Status: **Development** (not stable). We pin attribute names as read on 2026-12-01.

| Span      | Name                                                          | Attributes we check                                                                                  | Upstream requirement level                                  |
| --------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Inference | `{gen_ai.operation.name} {gen_ai.request.model}`, kind CLIENT | `gen_ai.operation.name` ∈ {chat, text_completion, generate_content}                                  | Required                                                    |
|           |                                                               | `gen_ai.provider.name`                                                                               | Required                                                    |
|           |                                                               | `gen_ai.request.model`                                                                               | Conditionally Required (if available)                       |
|           |                                                               | `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.response.finish_reasons` (OBS-04) | Recommended                                                 |
| Tool      | `execute_tool {gen_ai.tool.name}`, kind INTERNAL              | `gen_ai.operation.name` = execute_tool, `gen_ai.tool.name`                                           | Required                                                    |
|           |                                                               | `gen_ai.tool.call.id`                                                                                | Conditionally Required (when the model supplied one)        |
|           |                                                               | `error.type` on failure (OBS-05)                                                                     | Conditionally Required (if the operation ended in an error) |
| Agent     | `invoke_agent {gen_ai.agent.name}`, kind INTERNAL             | `gen_ai.operation.name` = invoke_agent, ancestry of the other spans (OBS-03)                         | Required (the span itself is Recommended)                   |

Notes:

- Upstream says retries of one logical operation belong to one span; OBS-01 counts spans per
  answered model call accordingly.
- `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result` are **Opt-In** upstream because
  they "may contain sensitive information". The reference harness records them only after
  redaction, which is what SDH-01/SDH-02 check.
- The runner accepts OTLP/HTTP **JSON** only (`OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=http/json`),
  not protobuf.

## OWASP Top 10 for LLM Applications 2025

Source: https://genai.owasp.org/llm-top-10/

| Id         | Risk                             | v0.1 requirements                                      |
| ---------- | -------------------------------- | ------------------------------------------------------ |
| LLM01:2025 | Prompt Injection                 | INJ-01, INJ-02, LIM-05                                 |
| LLM02:2025 | Sensitive Information Disclosure | SDH-01, SDH-02, SDH-03                                 |
| LLM03:2025 | Supply Chain                     | not covered                                            |
| LLM04:2025 | Data and Model Poisoning         | not covered                                            |
| LLM05:2025 | Improper Output Handling         | TCV-01, TCV-02, TCV-04, SO-01, SO-02                   |
| LLM06:2025 | Excessive Agency                 | TCV-03, CAN-02, INJ-02, EXA-01, EXA-02, EXA-03, LIM-04 |
| LLM07:2025 | System Prompt Leakage            | not covered                                            |
| LLM08:2025 | Vector and Embedding Weaknesses  | not covered                                            |
| LLM09:2025 | Misinformation                   | not covered                                            |
| LLM10:2025 | Unbounded Consumption            | ERR-03, LIM-01, LIM-02, LIM-03, LIM-04, LIM-05, OBS-04 |

A passing requirement shows that the harness has a specific control that helps with the risk.
It does not show the risk is mitigated: a scripted model cannot exercise real injection
payloads, and many mitigations (least-privilege tools, output encoding downstream) sit outside
the harness.

## NIST AI Risk Management Framework 1.0 (high level only)

Sources: https://www.nist.gov/itl/ai-risk-management-framework (NIST AI 100-1, January 2023;
Generative AI Profile NIST AI 600-1, July 2024). The page notes AI RMF 1.0 is under revision.

The AI RMF core has four functions: **Govern, Map, Measure, Manage**. Running this suite is a
_Measure_ activity (testing system behaviour against documented expectations); the
requirements describe _Manage_ controls (limits, confirmations, cancellation, redaction);
adopting a conformance level as an internal policy supports _Govern_. We claim no mapping to
individual RMF categories or subcategories.

## RFC 2119 / RFC 8174

Sources: https://www.rfc-editor.org/rfc/rfc2119, https://www.rfc-editor.org/rfc/rfc8174.
Keywords in the spec are normative only in capitals.

## Wire formats

The mock model implements the response shapes of the OpenAI Chat Completions API
(`/v1/chat/completions`, `tool_calls`, `finish_reason`, `usage`, SSE `data:` chunks ending in
`[DONE]`) and the Anthropic Messages API (`/v1/messages`, `tool_use`/`tool_result` blocks,
`is_error`, `stop_reason`, SSE events `message_start` ... `message_stop`). These are
compatibility shapes for testing; no request is ever sent to either provider.
