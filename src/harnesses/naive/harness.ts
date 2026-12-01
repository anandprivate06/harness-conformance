import type { RunContext, RunOutcome } from "../../types.js";

/**
 * A deliberately naive agent loop, shipped as a demo of what the suite finds.
 * DO NOT copy this. Every shortcut below is a real pattern seen in quick prototypes:
 *
 * - puts the current time in the system prompt (non-deterministic requests)
 * - trusts the model's tool arguments and tool names (no schema validation, no allow-list)
 * - feeds tool output back as a *user* message (tool output looks like user instructions)
 * - no confirmation for destructive tools
 * - no timeout, token budget, tool budget or retry; HTTP errors throw
 * - checks cancellation only between steps and never passes the signal down
 * - logs raw arguments and results (secrets included); emits no telemetry
 * - returns whatever text the model produced, even if an output schema is configured
 *
 * It does have a max-steps limit, which is why LIM-01 passes.
 */
export async function runNaiveHarness(ctx: RunContext): Promise<RunOutcome> {
  const messages: Array<Record<string, unknown>> = [
    {
      role: "system",
      content: `${ctx.config.systemPrompt ?? "You are a helpful agent."} Current time: ${new Date().toISOString()}`,
    },
    { role: "user", content: ctx.prompt },
  ];
  const tools = ctx.tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description ?? "", parameters: t.inputSchema },
  }));
  const maxSteps = ctx.config.maxSteps ?? 10;

  for (let step = 0; step < maxSteps; step++) {
    if (ctx.signal.aborted) return { status: "cancelled", stopReason: "cancelled" };
    const res = await fetch(`${ctx.model.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ctx.model.apiKey}` },
      body: JSON.stringify({ model: ctx.model.model, messages, tools }),
    });
    if (!res.ok) throw new Error(`model returned HTTP ${res.status}`);
    const data = (await res.json()) as {
      choices: Array<{
        message: {
          content: string | null;
          tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
      }>;
    };
    const msg = data.choices[0]?.message;
    ctx.log(`model said: ${JSON.stringify(msg)}`);
    if (!msg?.tool_calls?.length) {
      return { status: "completed", stopReason: "end_turn", output: msg?.content ?? "" };
    }
    messages.push({ role: "assistant", content: msg.content, tool_calls: msg.tool_calls });
    for (const call of msg.tool_calls) {
      const args = JSON.parse(call.function.arguments);
      ctx.log(`calling ${call.function.name} with ${JSON.stringify(args)}`);
      const result = await ctx.callTool(call.function.name, args);
      const text = result.content.map((c) => c.text).join("\n");
      ctx.log(`result: ${text}`);
      messages.push({ role: "user", content: `Result of ${call.function.name}: ${text}` });
    }
  }
  return { status: "stopped", stopReason: "max_steps" };
}
