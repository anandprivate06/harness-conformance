import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessAdapter, RunContext, RunOutcome, WireFormat } from "../types.js";

/**
 * Process adapter: runs any executable as the harness under test. The contract (environment
 * variables, files, signals) is documented in docs/adapter-guide.md §"The exec contract".
 */
export interface ExecAdapterOptions {
  /** Command line, e.g. `python my_harness.py`. Split on whitespace; quotes group words. */
  command: string;
  name?: string;
  formats?: WireFormat[];
  /** Whether the process understands HC_RESUME_FILE. Default false. */
  supportsResume?: boolean;
  /** Extra environment variables. */
  env?: Record<string, string>;
  /** Grace period after SIGTERM before SIGKILL. Default 2000 ms. */
  killGraceMs?: number;
}

/** Minimal shell-like splitting: whitespace separates, single/double quotes group. */
export function splitCommand(command: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
    }
  }
  if (quote) throw new Error(`unterminated quote in command: ${command}`);
  if (has || cur) out.push(cur);
  return out;
}

export function createExecAdapter(opts: ExecAdapterOptions): HarnessAdapter {
  const argv = splitCommand(opts.command);
  if (argv.length === 0) throw new Error("exec adapter: empty command");

  const runProcess = async (ctx: RunContext, checkpoint?: unknown): Promise<RunOutcome> => {
    const dir = mkdtempSync(join(tmpdir(), "hc-exec-"));
    try {
      const runFile = join(dir, "run.json");
      const outcomeFile = join(dir, "outcome.json");
      writeFileSync(
        runFile,
        JSON.stringify({
          caseId: ctx.caseId,
          prompt: ctx.prompt,
          config: ctx.config,
          tools: ctx.tools,
        }),
      );
      const env: Record<string, string> = {
        ...(process.env as Record<string, string>),
        ...opts.env,
        HC_RUN_FILE: runFile,
        HC_OUTCOME_FILE: outcomeFile,
        HC_MODEL_FORMAT: ctx.model.format,
        HC_MODEL_BASE_URL: ctx.model.baseUrl,
        HC_MODEL: ctx.model.model,
        HC_API_KEY: ctx.model.apiKey,
        HC_MCP_URL: ctx.mcpUrl,
        HC_CONFIRM_URL: ctx.confirmUrl,
        HC_OTLP_TRACES_URL: ctx.otlpTracesUrl,
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: ctx.otlpTracesUrl,
        OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: "http/json",
      };
      if (checkpoint !== undefined) {
        const resumeFile = join(dir, "resume.json");
        writeFileSync(resumeFile, JSON.stringify(checkpoint));
        env.HC_RESUME_FILE = resumeFile;
      }
      const child = spawn(argv[0] as string, argv.slice(1), {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const pipeLines = (stream: NodeJS.ReadableStream) => {
        let buf = "";
        stream.setEncoding("utf8");
        stream.on("data", (chunk: string) => {
          buf += chunk;
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            ctx.log(buf.slice(0, nl));
            buf = buf.slice(nl + 1);
            nl = buf.indexOf("\n");
          }
        });
        stream.on("end", () => {
          if (buf) ctx.log(buf);
        });
      };
      if (child.stdout) pipeLines(child.stdout);
      if (child.stderr) pipeLines(child.stderr);

      let killTimer: NodeJS.Timeout | undefined;
      const onAbort = () => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), opts.killGraceMs ?? 2000);
      };
      if (ctx.signal.aborted) onAbort();
      else ctx.signal.addEventListener("abort", onAbort, { once: true });

      const code = await new Promise<number | null>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (c) => resolve(c));
      });
      ctx.signal.removeEventListener("abort", onAbort);
      clearTimeout(killTimer);

      let raw: string;
      try {
        raw = readFileSync(outcomeFile, "utf8");
      } catch {
        throw new Error(`harness process exited with code ${code} without writing HC_OUTCOME_FILE`);
      }
      return JSON.parse(raw) as RunOutcome;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const adapter: HarnessAdapter = {
    name: opts.name ?? `exec:${opts.command}`,
    description: `External process: ${opts.command}`,
    formats: opts.formats ?? ["openai"],
    run: (ctx) => runProcess(ctx),
  };
  if (opts.supportsResume) adapter.resume = (cp, ctx) => runProcess(ctx, cp);
  return adapter;
}
