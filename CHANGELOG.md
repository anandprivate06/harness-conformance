# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). Spec versions are tracked separately in
[spec/README.md](spec/README.md).

## [0.1.0] - 2026-12-01

### Added

- Specification v0.1.0 (draft): 34 requirements across 10 areas (TCV, ERR, LIM, CAN, DET, INJ,
  SDH, EXA, OBS, SO), conformance levels Core / Standard / Hardened, and mappings to OWASP Top 10
  for LLM Applications 2025 and NIST AI RMF 1.0.
- 44 test cases as YAML data, with a JSON Schema 2020-12 for the case format.
- Runner with a local mock server: scripted OpenAI Chat Completions and Anthropic Messages
  (JSON and SSE), MCP tools over JSON-RPC, confirmation hook, OTLP/HTTP JSON trace receiver.
- OpenTelemetry GenAI span checks (inference, execute_tool, invoke_agent, usage, error.type).
- Reports: JSON, JUnit XML, Markdown summary with OWASP mapping table, shields.io badge JSON.
- Adapters: `reference`, `reference-anthropic`, `reference-mcp`, `naive`, `exec:<command>`, and
  module paths. Adapter template and guide.
- CLI: `run`, `list`, `validate`.
