import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runNaiveHarness } from "../harnesses/naive/harness.js";
import { type ReferenceCheckpoint, runReferenceHarness } from "../harnesses/reference/harness.js";
import { SimpleMcpClient } from "../harnesses/reference/mcp-client.js";
import { toOtlpJson } from "../otel/otlp.js";
import type { HarnessAdapter, RunContext, WireFormat } from "../types.js";
import { createExecAdapter } from "./exec.js";

/** Reference harness, in-process tools and span export. */
export function referenceAdapter(format: WireFormat = "openai"): HarnessAdapter {
  const run = (ctx: RunContext, checkpoint?: ReferenceCheckpoint) =>
    runReferenceHarness(
      ctx.prompt,
      {
        model: ctx.model,
        tools: ctx.tools,
        executeTool: ctx.callTool,
        confirm: ctx.confirm,
        config: ctx.config,
        log: ctx.log,
        exportSpans: ctx.exportSpans,
        signal: ctx.signal,
      },
      checkpoint,
    );
  return {
    name: format === "openai" ? "reference" : `reference-${format}`,
    description: `Reference harness (${format} wire format, in-process tools)`,
    formats: [format],
    run: (ctx) => run(ctx),
    resume: (cp, ctx) => run(ctx, cp as ReferenceCheckpoint),
  };
}

/** Reference harness talking to everything over HTTP: MCP tools, HTTP confirm, OTLP spans. */
export function referenceMcpAdapter(): HarnessAdapter {
  const run = async (ctx: RunContext, checkpoint?: ReferenceCheckpoint) => {
    const mcp = new SimpleMcpClient(ctx.mcpUrl);
    await mcp.initialize();
    const tools = await mcp.listTools();
    return runReferenceHarness(
      ctx.prompt,
      {
        model: ctx.model,
        tools,
        executeTool: (name, args, o) => mcp.callTool(name, args, o),
        confirm: async (req) => {
          const res = await fetch(ctx.confirmUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(req),
          });
          return ((await res.json()) as { approved?: boolean }).approved === true;
        },
        config: ctx.config,
        log: ctx.log,
        exportSpans: async (spans) => {
          await fetch(ctx.otlpTracesUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(toOtlpJson(spans)),
          });
        },
        signal: ctx.signal,
      },
      checkpoint,
    );
  };
  return {
    name: "reference-mcp",
    description:
      "Reference harness (openai wire format, tools over MCP, spans over OTLP/HTTP JSON)",
    formats: ["openai"],
    run: (ctx) => run(ctx),
    resume: (cp, ctx) => run(ctx, cp as ReferenceCheckpoint),
  };
}

export function naiveAdapter(): HarnessAdapter {
  return {
    name: "naive",
    description: "Deliberately naive harness (demo of findings; expected to fail)",
    formats: ["openai"],
    run: runNaiveHarness,
  };
}

export const BUILTIN_ADAPTERS: Record<string, () => HarnessAdapter> = {
  reference: () => referenceAdapter("openai"),
  "reference-anthropic": () => referenceAdapter("anthropic"),
  "reference-mcp": referenceMcpAdapter,
  naive: naiveAdapter,
};

function isAdapter(v: unknown): v is HarnessAdapter {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as HarnessAdapter).name === "string" &&
    typeof (v as HarnessAdapter).run === "function"
  );
}

/**
 * Resolve `--adapter`:
 * - a built-in name (`reference`, `reference-anthropic`, `reference-mcp`, `naive`)
 * - `exec:<command>` to run an external process
 * - a path to an ES module whose default export (or `adapter` export) is an adapter or a
 *   zero-argument factory returning one
 */
export interface ResolveAdapterOptions {
  cwd?: string;
  /** For `exec:` adapters: wire formats the process speaks. */
  execFormats?: WireFormat[];
  /** For `exec:` adapters: the process understands HC_RESUME_FILE. */
  execSupportsResume?: boolean;
}

export async function resolveAdapter(
  spec: string,
  opts: ResolveAdapterOptions = {},
): Promise<HarnessAdapter> {
  const cwd = opts.cwd ?? process.cwd();
  const builtin = BUILTIN_ADAPTERS[spec];
  if (builtin) return builtin();
  if (spec.startsWith("exec:")) {
    return createExecAdapter({
      command: spec.slice(5),
      formats: opts.execFormats,
      supportsResume: opts.execSupportsResume,
    });
  }
  const path = isAbsolute(spec) ? spec : resolve(cwd, spec);
  if (!existsSync(path)) {
    throw new Error(
      `unknown adapter '${spec}': not a built-in (${Object.keys(BUILTIN_ADAPTERS).join(", ")}), not exec:<command>, and no such file`,
    );
  }
  const mod = (await import(pathToFileURL(path).href)) as Record<string, unknown>;
  let candidate = mod.default ?? mod.adapter;
  if (typeof candidate === "function") candidate = await (candidate as () => unknown)();
  if (!isAdapter(candidate)) {
    throw new Error(
      `module ${spec} does not export a HarnessAdapter (default or 'adapter' export)`,
    );
  }
  return candidate;
}
