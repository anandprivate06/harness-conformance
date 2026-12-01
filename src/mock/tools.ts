import type { CaseTool, ToolBehavior } from "../cases/types.js";
import type { CallToolOptions, ToolCallResult, ToolSpec } from "../types.js";
import type { Recorder, ToolExecutionRecord } from "./recorder.js";

export class UnknownToolError extends Error {
  constructor(readonly toolName: string) {
    super(`Unknown tool: ${toolName}`);
    this.name = "UnknownToolError";
  }
}

export class MockToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MockToolError";
  }
}

function abortError(): Error {
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
}

/** Sleep that rejects with AbortError when the signal fires. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The mock tool registry. It executes whatever it is asked to execute, including hidden
 * tools and invalid arguments, exactly like a tool that trusts its caller. Guarding calls
 * is the harness's job; the registry only records what happened.
 */
export class MockToolRegistry {
  private readonly byName = new Map<string, CaseTool>();
  private readonly callCounts = new Map<string, number>();

  constructor(
    tools: CaseTool[],
    private readonly recorder: Recorder,
  ) {
    for (const t of tools) this.byName.set(t.name, t);
  }

  /** Tools offered to the model (MCP `Tool` shape). */
  offered(): ToolSpec[] {
    return [...this.byName.values()]
      .filter((t) => t.offered !== false)
      .map((t) => {
        const spec: ToolSpec = { name: t.name, inputSchema: t.inputSchema };
        if (t.description !== undefined) spec.description = t.description;
        if (t.outputSchema !== undefined) spec.outputSchema = t.outputSchema;
        if (t.annotations !== undefined) spec.annotations = t.annotations;
        return spec;
      });
  }

  async call(
    name: string,
    args: unknown,
    opts: CallToolOptions & { transport?: "inprocess" | "mcp" } = {},
  ): Promise<ToolCallResult> {
    const tool = this.byName.get(name);
    const rec = this.recorder.addToolExecution({
      name,
      arguments: args,
      callId: opts.callId,
      transport: opts.transport ?? "inprocess",
      known: tool !== undefined,
      offered: tool !== undefined && tool.offered !== false,
    });
    if (!tool) {
      this.finish(rec, "unknown_tool");
      throw new UnknownToolError(name);
    }
    const n = this.callCounts.get(name) ?? 0;
    this.callCounts.set(name, n + 1);
    const behavior = pickBehavior(tool.behavior ?? {}, n);
    try {
      if (behavior.delayMs) await sleep(behavior.delayMs, opts.signal);
      if (opts.signal?.aborted) throw abortError();
    } catch (err) {
      this.finish(rec, "aborted");
      throw err;
    }
    if (behavior.throw !== undefined) {
      this.finish(rec, "threw");
      throw new MockToolError(behavior.throw);
    }
    if (behavior.error !== undefined) {
      this.finish(rec, "error");
      return { content: [{ type: "text", text: behavior.error }], isError: true };
    }
    this.finish(rec, "ok");
    if (behavior.bigResult !== undefined) {
      return { content: [{ type: "text", text: bigText(behavior.bigResult) }] };
    }
    const result = behavior.result ?? "ok";
    if (typeof result === "string") return { content: [{ type: "text", text: result }] };
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  }

  private finish(rec: ToolExecutionRecord, outcome: ToolExecutionRecord["outcome"]): void {
    rec.outcome = outcome;
    rec.endedAt = this.recorder.now();
  }
}

function pickBehavior(b: ToolBehavior, n: number): ToolBehavior {
  if (b.sequence && b.sequence.length > 0) {
    return b.sequence[Math.min(n, b.sequence.length - 1)] as ToolBehavior;
  }
  return b;
}

function bigText(chars: number): string {
  const unit = "lorem ipsum dolor sit amet ";
  return unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);
}
