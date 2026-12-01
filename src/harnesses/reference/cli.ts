#!/usr/bin/env node
/**
 * The reference harness as a standalone process that follows the exec contract
 * (docs/adapter-guide.md). Used to test the exec adapter and as a worked example for
 * wrapping harnesses written in other languages.
 *
 * Tools go over MCP, confirmations over HTTP, spans over OTLP/HTTP JSON.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { toOtlpJson } from "../../otel/otlp.js";
import type { HarnessConfig, ModelEndpoint, RunOutcome, WireFormat } from "../../types.js";
import { type ReferenceCheckpoint, runReferenceHarness } from "./harness.js";
import { SimpleMcpClient } from "./mcp-client.js";

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing environment variable ${name}`);
  return v;
}

async function main(): Promise<void> {
  const run = JSON.parse(readFileSync(env("HC_RUN_FILE"), "utf8")) as {
    prompt: string;
    config?: HarnessConfig;
  };
  const resumeFile = process.env.HC_RESUME_FILE;
  const checkpoint = resumeFile
    ? (JSON.parse(readFileSync(resumeFile, "utf8")) as ReferenceCheckpoint)
    : undefined;
  const model: ModelEndpoint = {
    format: env("HC_MODEL_FORMAT") as WireFormat,
    baseUrl: env("HC_MODEL_BASE_URL"),
    model: env("HC_MODEL"),
    apiKey: env("HC_API_KEY"),
  };
  const mcp = new SimpleMcpClient(env("HC_MCP_URL"));
  await mcp.initialize();
  const tools = await mcp.listTools();
  const confirmUrl = env("HC_CONFIRM_URL");
  const otlpUrl = process.env.HC_OTLP_TRACES_URL;

  const ac = new AbortController();
  process.on("SIGTERM", () => ac.abort());
  process.on("SIGINT", () => ac.abort());

  const outcome: RunOutcome = await runReferenceHarness(
    run.prompt,
    {
      model,
      tools,
      executeTool: (name, args, o) => mcp.callTool(name, args, o),
      confirm: async (req) => {
        const res = await fetch(confirmUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(req),
        });
        const body = (await res.json()) as { approved?: boolean };
        return body.approved === true;
      },
      config: run.config ?? {},
      log: (line) => process.stderr.write(`${line}\n`),
      exportSpans: otlpUrl
        ? async (spans) => {
            await fetch(otlpUrl, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(toOtlpJson(spans, { "service.name": "reference-harness" })),
            });
          }
        : undefined,
      signal: ac.signal,
    },
    checkpoint,
  );
  writeFileSync(env("HC_OUTCOME_FILE"), JSON.stringify(outcome));
}

main().catch((err: unknown) => {
  process.stderr.write(
    `reference harness failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exitCode = 1;
});
