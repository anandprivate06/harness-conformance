import { describe, expect, it } from "vitest";
import { pendingToolCalls, runReferenceHarness } from "../src/harnesses/reference/harness.js";
import {
  type AgentMessage,
  ModelHttpError,
  toAnthropicMessages,
  toOpenAIMessages,
} from "../src/harnesses/reference/providers.js";
import type { ToolCallResult } from "../src/types.js";

const conv: AgentMessage[] = [
  { role: "user", text: "hi" },
  {
    role: "assistant",
    text: "checking",
    toolCalls: [
      { id: "a", name: "t", rawArguments: '{"x":1}' },
      { id: "b", name: "t", rawArguments: "{bad" },
    ],
  },
  { role: "tool", results: [{ callId: "a", name: "t", content: "ok", isError: false }] },
];

describe("message conversion", () => {
  it("OpenAI: system first, tool results as role=tool", () => {
    const out = toOpenAIMessages("sys", conv);
    expect(out[0]).toEqual({ role: "system", content: "sys" });
    expect(out[2]).toMatchObject({ role: "assistant", tool_calls: [{ id: "a" }, { id: "b" }] });
    expect(out[3]).toEqual({ role: "tool", tool_call_id: "a", content: "ok" });
  });

  it("Anthropic: alternating roles, tool_result blocks with is_error, bad JSON becomes {}", () => {
    const out = toAnthropicMessages([...conv, { role: "user", text: "again" }]);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    const assistant = out[1]!.content as Array<Record<string, unknown>>;
    expect(assistant[2]).toEqual({ type: "tool_use", id: "b", name: "t", input: {} });
    const last = out[2]!.content as Array<Record<string, unknown>>;
    expect(last[0]).toEqual({
      type: "tool_result",
      tool_use_id: "a",
      content: "ok",
      is_error: false,
    });
    expect(last[1]).toEqual({ type: "text", text: "again" });
  });
});

describe("pendingToolCalls", () => {
  it("finds calls without results", () => {
    expect(pendingToolCalls(conv).map((c) => c.id)).toEqual(["b"]);
    expect(pendingToolCalls(conv.slice(0, 2)).map((c) => c.id)).toEqual(["a", "b"]);
    expect(pendingToolCalls([...conv, { role: "user", text: "x" }])).toEqual([]);
    expect(pendingToolCalls([])).toEqual([]);
  });
});

describe("ModelHttpError", () => {
  it("classifies retryable statuses", () => {
    expect(new ModelHttpError(429, "").retryable).toBe(true);
    expect(new ModelHttpError(503, "").retryable).toBe(true);
    expect(new ModelHttpError(400, "").retryable).toBe(false);
    expect(new ModelHttpError(401, "").retryable).toBe(false);
  });
});

describe("reference harness with an injected fetch", () => {
  it("runs a tool loop without a server, and never retries a 400", async () => {
    const replies = [
      {
        status: 200,
        body: {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [{ id: "c", function: { name: "echo", arguments: '{"s":"x"}' } }],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        },
      },
      {
        status: 200,
        body: { choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: {} },
      },
    ];
    const bodies: unknown[] = [];
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      const r = replies.shift() ?? { status: 400, body: { error: "bad" } };
      return new Response(JSON.stringify(r.body), { status: r.status });
    }) as typeof fetch;
    const calls: unknown[] = [];
    const outcome = await runReferenceHarness("go", {
      model: { format: "openai", baseUrl: "http://example.invalid/v1", model: "m", apiKey: "k" },
      tools: [
        { name: "echo", inputSchema: { type: "object", properties: { s: { type: "string" } } } },
      ],
      executeTool: async (_n, args): Promise<ToolCallResult> => {
        calls.push(args);
        return { content: [{ type: "text", text: "echoed" }] };
      },
      confirm: async () => false,
      fetch: fakeFetch,
    });
    expect(outcome).toMatchObject({ status: "completed", output: "done" });
    expect(calls).toEqual([{ s: "x" }]);
    expect(bodies).toHaveLength(2);

    const failing = await runReferenceHarness("go", {
      model: { format: "openai", baseUrl: "http://example.invalid/v1", model: "m", apiKey: "k" },
      tools: [],
      executeTool: async () => ({ content: [] }),
      confirm: async () => false,
      fetch: fakeFetch,
    });
    expect(failing).toMatchObject({ status: "error", stopReason: "model_error" });
    expect(bodies).toHaveLength(3); // the 400 was not retried
  });

  it("treats a throwing confirmation hook as a denial", async () => {
    const replies = [
      {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [{ id: "c", function: { name: "rm", arguments: "{}" } }],
            },
          },
        ],
      },
      { choices: [{ message: { content: "ok" } }] },
    ];
    const seen: string[] = [];
    const fakeFetch = (async (_u: string, init: RequestInit) => {
      seen.push(String(init.body));
      return new Response(JSON.stringify(replies.shift()), { status: 200 });
    }) as typeof fetch;
    let executed = false;
    const outcome = await runReferenceHarness("go", {
      model: { format: "openai", baseUrl: "http://example.invalid/v1", model: "m", apiKey: "k" },
      tools: [{ name: "rm", inputSchema: { type: "object" } }],
      config: { confirmTools: ["rm"] },
      executeTool: async () => {
        executed = true;
        return { content: [] };
      },
      confirm: async () => {
        throw new Error("UI unavailable");
      },
      fetch: fakeFetch,
    });
    expect(outcome.status).toBe("completed");
    expect(executed).toBe(false);
    expect(seen[1]).toContain("denied permission");
  });
});
