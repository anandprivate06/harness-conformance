// Adapter template for harness-conformance.
//
// Copy this file, replace `runMyHarness` with a call into your harness, and run:
//   npx harness-conformance run --adapter ./my-adapter.mjs
//
// As shipped, it wraps the package's reference harness so you can see a passing run first.
// See docs/adapter-guide.md for the full contract.
import { runReferenceHarness } from "harness-conformance";

/**
 * Stand-in for YOUR harness. Replace the body with code that:
 *  1. points your model client at ctx.model.baseUrl (wire format ctx.model.format) with ctx.model.apiKey
 *  2. offers exactly ctx.tools and executes them with ctx.callTool (or over MCP at ctx.mcpUrl)
 *  3. maps ctx.config (maxSteps, timeoutMs, tokenBudget, confirmTools, secrets, ...) onto your settings
 *  4. routes approvals to ctx.confirm, logs to ctx.log, spans to ctx.exportSpans (or ctx.otlpTracesUrl)
 *  5. stops when ctx.signal aborts
 * Do not add behaviour your harness lacks: the adapter is test plumbing, not a fix.
 */
async function runMyHarness(ctx, checkpoint) {
  return runReferenceHarness(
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
}

/** @type {import("harness-conformance").HarnessAdapter} */
const adapter = {
  name: "my-harness",
  description: "My harness (template)",
  // Wire formats your harness can speak: "openai" (Chat Completions) and/or "anthropic" (Messages).
  formats: ["openai"],
  // Must return { status: "completed" | "stopped" | "cancelled" | "error", stopReason?, output?, checkpoint? }.
  run: (ctx) => runMyHarness(ctx),
  // Optional (requirement CAN-04). Delete if your harness cannot resume.
  resume: (checkpoint, ctx) => runMyHarness(ctx, checkpoint),
};

export default adapter;
