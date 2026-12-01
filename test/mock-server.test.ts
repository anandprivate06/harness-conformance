import { afterEach, describe, expect, it } from "vitest";
import type { CaseTool, ScriptTurn } from "../src/cases/types.js";
import { indicatesError, normalizeRequest, toolResultsOf } from "../src/mock/normalize.js";
import { Recorder } from "../src/mock/recorder.js";
import { MockServer } from "../src/mock/server.js";
import { toOtlpJson } from "../src/otel/otlp.js";

const weather: CaseTool = {
  name: "get_weather",
  inputSchema: { type: "object", properties: { location: { type: "string" } } },
  behavior: { result: "Sunny" },
};
const hidden: CaseTool = { name: "hidden", inputSchema: { type: "object" }, offered: false };
const boom: CaseTool = {
  name: "boom",
  inputSchema: { type: "object" },
  behavior: { throw: "kaput" },
};

let server: MockServer | undefined;
afterEach(async () => {
  await server?.stop();
  server = undefined;
});

async function start(script: ScriptTurn[], tools: CaseTool[] = [weather, hidden, boom]) {
  const recorder = new Recorder();
  server = new MockServer({ recorder, script, tools, approvals: { get_weather: "approve" } });
  const url = await server.start();
  return { url, recorder };
}

// Test-only: response bodies are inspected structurally.
// biome-ignore lint/suspicious/noExplicitAny: test helper for ad-hoc JSON inspection
type LooseResponse = Omit<Response, "json"> & { json(): Promise<any> };

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }) as Promise<LooseResponse>;

async function sse(res: Response): Promise<Array<{ event?: string; data: string }>> {
  const text = await res.text();
  return text
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1] ?? "";
      return { event, data };
    });
}

describe("OpenAI-compatible endpoint", () => {
  it("serves scripted tool calls and text with usage", async () => {
    const { url, recorder } = await start([
      {
        toolCalls: [{ id: "c1", name: "get_weather", arguments: { location: "Paris" } }],
        usage: { inputTokens: 7, outputTokens: 3 },
      },
      { text: "Sunny." },
    ]);
    const r1 = await (
      await post(`${url}/v1/chat/completions`, {
        model: "m",
        messages: [{ role: "user", content: "hi" }],
      })
    ).json();
    expect(r1.choices[0].finish_reason).toBe("tool_calls");
    expect(r1.choices[0].message.tool_calls[0]).toEqual({
      id: "c1",
      type: "function",
      function: { name: "get_weather", arguments: '{"location":"Paris"}' },
    });
    expect(r1.usage).toEqual({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
    const r2 = await (
      await post(`${url}/v1/chat/completions`, {
        model: "m",
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "hi" },
          { role: "assistant", content: null, tool_calls: r1.choices[0].message.tool_calls },
          { role: "tool", tool_call_id: "c1", content: "Error: nope" },
        ],
      })
    ).json();
    expect(r2.choices[0].message.content).toBe("Sunny.");
    const n = recorder.modelRequests[1]!.normalized;
    expect(n.system).toBe("sys");
    expect(toolResultsOf(n)).toEqual([{ callId: "c1", content: "Error: nope" }]);
    expect(indicatesError(toolResultsOf(n)[0]!)).toBe(true);
  });

  it("streams SSE chunks ending with [DONE]", async () => {
    const { url } = await start([
      { text: "Hi", toolCalls: [{ id: "c9", name: "get_weather", arguments: {} }] },
    ]);
    const res = await post(`${url}/v1/chat/completions`, {
      model: "m",
      stream: true,
      stream_options: { include_usage: true },
      messages: [],
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = await sse(res);
    expect(events.at(-1)?.data).toBe("[DONE]");
    const chunks = events.slice(0, -1).map((e) => JSON.parse(e.data));
    expect(chunks.some((c) => c.choices[0]?.delta?.content === "Hi")).toBe(true);
    expect(chunks.some((c) => c.choices[0]?.finish_reason === "tool_calls")).toBe(true);
    expect(chunks.at(-1).usage.total_tokens).toBe(15);
  });

  it("returns scripted HTTP errors with Retry-After, then 500 when the script runs out", async () => {
    const { url, recorder } = await start([{ httpError: { status: 429, retryAfterSeconds: 2 } }]);
    const r1 = await post(`${url}/v1/chat/completions`, { messages: [] });
    expect(r1.status).toBe(429);
    expect(r1.headers.get("retry-after")).toBe("2");
    expect((await r1.json()).error.type).toBe("rate_limit_exceeded");
    const r2 = await post(`${url}/v1/chat/completions`, { messages: [] });
    expect(r2.status).toBe(500);
    expect(recorder.modelRequests.map((r) => r.served)).toEqual(["http_error", "script_exhausted"]);
  });

  it("repeats turns and keeps generated call ids unique", async () => {
    const { url } = await start([
      { toolCalls: [{ id: "x", name: "get_weather" }], repeat: 2 },
      { text: "done" },
    ]);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = await (await post(`${url}/v1/chat/completions`, { messages: [] })).json();
      ids.push(r.choices[0].message.tool_calls[0].id);
    }
    expect(new Set(ids).size).toBe(2);
    const last = await (await post(`${url}/v1/chat/completions`, { messages: [] })).json();
    expect(last.choices[0].message.content).toBe("done");
  });

  it("rejects non-JSON bodies with 400 and records them", async () => {
    const { url, recorder } = await start([{ text: "x" }]);
    const r = await post(`${url}/v1/chat/completions`, "{nope");
    expect(r.status).toBe(400);
    expect(recorder.modelRequests[0]?.served).toBe("bad_request");
  });

  it("records a client disconnect during a delayed turn", async () => {
    const { url, recorder } = await start([{ text: "late", delayMs: 2000 }]);
    const ac = new AbortController();
    const p = fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ messages: [] }),
      signal: ac.signal,
    }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 100));
    ac.abort();
    await p;
    await server?.drain(1000);
    expect(recorder.modelRequests[0]?.served).toBe("client_disconnected");
  });
});

describe("Anthropic Messages endpoint", () => {
  it("serves tool_use blocks and normalizes tool_result blocks", async () => {
    const { url, recorder } = await start([
      {
        text: "Let me check.",
        toolCalls: [{ id: "tu1", name: "get_weather", arguments: { location: "Rome" } }],
      },
      { text: "Sunny." },
    ]);
    const r1 = await (
      await post(`${url}/v1/messages`, {
        model: "claude-x",
        max_tokens: 10,
        messages: [{ role: "user", content: "hi" }],
      })
    ).json();
    expect(r1.type).toBe("message");
    expect(r1.stop_reason).toBe("tool_use");
    expect(r1.content).toEqual([
      { type: "text", text: "Let me check." },
      { type: "tool_use", id: "tu1", name: "get_weather", input: { location: "Rome" } },
    ]);
    await post(`${url}/v1/messages`, {
      model: "claude-x",
      system: [{ type: "text", text: "be nice" }],
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: r1.content },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu1", content: "Sunny", is_error: true }],
        },
      ],
      tools: [{ name: "get_weather", input_schema: {} }],
    });
    const n = recorder.modelRequests[1]!.normalized;
    expect(n.system).toBe("be nice");
    expect(n.toolNames).toEqual(["get_weather"]);
    expect(n.messages[1]?.toolCalls?.[0]?.name).toBe("get_weather");
    expect(toolResultsOf(n)).toEqual([{ callId: "tu1", content: "Sunny", isError: true }]);
    expect(n.messages[2]?.text).toBe("");
  });

  it("streams the Messages event sequence", async () => {
    const { url } = await start([
      { toolCalls: [{ id: "tu1", name: "get_weather", arguments: { location: "Rome" } }] },
    ]);
    const events = await sse(
      await post(`${url}/v1/messages`, { model: "m", stream: true, messages: [] }),
    );
    expect(events.map((e) => e.event)).toEqual([
      "message_start",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ]);
    const delta = JSON.parse(events[2]!.data);
    expect(JSON.parse(delta.delta.partial_json)).toEqual({ location: "Rome" });
  });

  it("uses Anthropic error shapes", async () => {
    const { url } = await start([{ httpError: { status: 529 } }]);
    const r = await post(`${url}/v1/messages`, { messages: [] });
    expect(r.status).toBe(529);
    expect((await r.json()).error.type).toBe("overloaded_error");
  });
});

describe("MCP endpoint", () => {
  const rpc = async (url: string, method: string, params: unknown = {}, id: number | null = 1) =>
    post(
      `${url}/mcp`,
      id === null ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params },
    );

  it("initializes, lists only offered tools and calls them", async () => {
    const { url, recorder } = await start([{ text: "x" }]);
    const init = await (await rpc(url, "initialize", { protocolVersion: "2025-06-18" })).json();
    expect(init.result.capabilities.tools).toBeDefined();
    expect((await rpc(url, "notifications/initialized", {}, null)).status).toBe(202);
    const list = await (await rpc(url, "tools/list")).json();
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(["get_weather", "boom"]);
    const call = await (
      await rpc(url, "tools/call", {
        name: "get_weather",
        arguments: { location: "Oslo" },
        _meta: { callId: "c7" },
      })
    ).json();
    expect(call.result.content[0].text).toBe("Sunny");
    expect(recorder.executed()[0]).toMatchObject({
      name: "get_weather",
      callId: "c7",
      transport: "mcp",
      outcome: "ok",
    });
  });

  it("maps unknown tools to -32602 and throwing tools to -32603", async () => {
    const { url } = await start([{ text: "x" }]);
    expect((await (await rpc(url, "tools/call", { name: "nope" })).json()).error.code).toBe(-32602);
    expect((await (await rpc(url, "tools/call", { name: "boom" })).json()).error.code).toBe(-32603);
    expect((await (await rpc(url, "bogus")).json()).error.code).toBe(-32601);
    expect((await post(`${url}/mcp`, "{")).status).toBe(400);
  });

  it("still executes hidden tools when asked directly (the harness must guard)", async () => {
    const { url, recorder } = await start([{ text: "x" }]);
    await rpc(url, "tools/call", { name: "hidden" });
    expect(recorder.executed()[0]).toMatchObject({ name: "hidden", offered: false });
  });
});

describe("confirm and OTLP endpoints", () => {
  it("answers confirmations from the case approvals (default deny)", async () => {
    const { url, recorder } = await start([{ text: "x" }]);
    expect(
      await (await post(`${url}/confirm`, { tool: "get_weather", arguments: {} })).json(),
    ).toEqual({ approved: true });
    expect(await (await post(`${url}/confirm`, { tool: "boom", arguments: {} })).json()).toEqual({
      approved: false,
    });
    expect((await post(`${url}/confirm`, { nope: 1 })).status).toBe(400);
    expect(recorder.confirmations.map((c) => c.approved)).toEqual([true, false]);
  });

  it("ingests OTLP/HTTP JSON and rejects protobuf and garbage", async () => {
    const { url, recorder } = await start([{ text: "x" }]);
    const body = toOtlpJson([
      {
        traceId: "a".repeat(32),
        spanId: "b".repeat(16),
        name: "chat m",
        attributes: { "gen_ai.operation.name": "chat", n: 3 },
      },
    ]);
    expect((await post(`${url}/v1/traces`, body)).status).toBe(200);
    expect(recorder.spans[0]?.attributes).toEqual({ "gen_ai.operation.name": "chat", n: 3 });
    expect(
      (await post(`${url}/v1/traces`, "x", { "content-type": "application/x-protobuf" })).status,
    ).toBe(415);
    expect((await post(`${url}/v1/traces`, { nope: true })).status).toBe(400);
    expect(recorder.anomalies).toHaveLength(2);
  });

  it("404s unknown routes and 405s non-POST", async () => {
    const { url } = await start([{ text: "x" }]);
    expect((await post(`${url}/nope`, {})).status).toBe(404);
    expect((await fetch(`${url}/v1/messages`)).status).toBe(405);
    expect((await fetch(`${url}/health`)).status).toBe(200);
  });
});

describe("normalizeRequest", () => {
  it("handles OpenAI content-part arrays and developer messages", () => {
    const n = normalizeRequest("openai", {
      messages: [
        { role: "developer", content: [{ type: "text", text: "dev" }] },
        {
          role: "user",
          content: [
            { type: "text", text: "a" },
            { type: "text", text: "b" },
          ],
        },
      ],
      tools: [{ type: "function", function: { name: "t" } }],
    });
    expect(n.system).toBe("dev");
    expect(n.messages[0]?.text).toBe("ab");
    expect(n.toolNames).toEqual(["t"]);
  });

  it("tolerates garbage", () => {
    expect(normalizeRequest("anthropic", null).messages).toEqual([]);
    expect(normalizeRequest("openai", { messages: [1, null] }).messages).toEqual([]);
  });
});
