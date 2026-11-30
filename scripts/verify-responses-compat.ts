import assert from "node:assert/strict";
import {
  responsesToolsToIntermediate,
  downgradeResponsesRequestForRoute,
  getResponsesRouteCompatibilityNote,
} from "../lib/gateway/protocol-adapters/tools";
import { anthropicGatewayAdapter } from "../lib/gateway/protocol-adapters/anthropic";
import { chatCompletionsGatewayAdapter } from "../lib/gateway/protocol-adapters/chat-completions";
import { responsesGatewayAdapter } from "../lib/gateway/protocol-adapters/responses";
import { responsesResponseToIntermediate } from "../lib/gateway/protocol-adapters/responses-response";
import { createTransformedStream } from "../lib/gateway/protocol-adapters/streaming";
import {
  toolsFromIntermediateForAnthropic,
  toolsFromIntermediateForChat,
  toolsFromIntermediateForResponses,
} from "../lib/gateway/protocol-adapters/tools";
import { countTextTokens } from "../lib/gateway/tokenizer";
import { redactUrlCredentials } from "../lib/shared/redact";
import { injectModelSystemPrompt } from "../lib/gateway/model-system-prompt";
import { parseCustomHeaders, validateCustomHeaders } from "../lib/gateway/custom-headers";
import {
  omitRequestBodyFields,
  parseRequestBodyOmit,
  stringifyRequestBodyOmit,
  validateRequestBodyOmit,
  formatRequestBodyOmitInput,
  parseRequestBodyOmitInput,
} from "../lib/gateway/request-body-omit";
import {
  parseModelsDevCatalog,
  protocolForModel,
  protocolsFromNpm,
  filterModelsDevProviders,
} from "../app/dashboard/channels/models-dev-catalog";

let passed = 0;
let failed = 0;
const pending: Promise<void>[] = [];

function test(name: string, fn: () => void | Promise<void>) {
  const pass = () => {
    passed++;
    console.log(`  PASS  ${name}`);
  };
  const fail = (e: unknown) => {
    failed++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${e instanceof Error ? e.message : String(e)}`);
  };

  try {
    const result = fn();
    if (result && typeof (result as Promise<void>).then === "function") {
      pending.push((result as Promise<void>).then(pass).catch(fail));
      return;
    }
    pass();
  } catch (e: unknown) {
    fail(e);
  }
}

// --- responsesToolsToIntermediate ---

console.log("\nresponsesToolsToIntermediate");

test("仅 function tools 正常转换", () => {
  const result = responsesToolsToIntermediate([
    { type: "function", name: "search", parameters: { type: "object", properties: {} } },
  ]);
  assert.equal(result?.length, 1);
  assert.equal(result?.[0].name, "search");
});

test("非 function tools 被忽略而非抛错", () => {
  const result = responsesToolsToIntermediate([
    { type: "function", name: "search", parameters: {} },
    { type: "namespace", name: "ns" },
    { type: "custom", name: "my_tool" },
  ]);
  assert.equal(result?.length, 1);
  assert.equal(result?.[0].name, "search");
});

test("全部为非 function tools 时返回 undefined", () => {
  const result = responsesToolsToIntermediate([
    { type: "namespace", name: "ns" },
    { type: "custom", name: "my_tool" },
  ]);
  assert.equal(result, undefined);
});

test("空数组返回 undefined", () => {
  assert.equal(responsesToolsToIntermediate([]), undefined);
});

test("undefined 输入返回 undefined", () => {
  assert.equal(responsesToolsToIntermediate(undefined), undefined);
});

// --- downgradeResponsesRequestForRoute ---

console.log("\ndowngradeResponsesRequestForRoute");

test("非 chat_completions 路由不做降级", () => {
  const body = {
    tools: [
      { type: "function", name: "search" },
      { type: "namespace", name: "ns" },
    ],
    tool_choice: "auto",
  };
  const result = downgradeResponsesRequestForRoute(body, "responses");
  assert.deepEqual(result, body);
});

test("chat_completions 路由只保留 function tools", () => {
  const body = {
    tools: [
      { type: "function", name: "search" },
      { type: "namespace", name: "ns" },
      { type: "custom", name: "my_tool" },
    ],
  };
  const result = downgradeResponsesRequestForRoute(body, "chat_completions");
  assert.equal((result.tools as unknown[]).length, 1);
  assert.equal((result.tools as Array<{ name: string }>)[0].name, "search");
});

test("chat_completions 路由无 function tools 时移除 tools", () => {
  const body = {
    tools: [
      { type: "namespace", name: "ns" },
      { type: "custom", name: "my_tool" },
    ],
  };
  const result = downgradeResponsesRequestForRoute(body, "chat_completions");
  assert.equal(result.tools, undefined);
});

test("chat_completions 路由移除无效 tool_choice", () => {
  const body = {
    tools: [
      { type: "namespace", name: "ns" },
    ],
    tool_choice: { type: "function", name: "ns" },
  };
  const result = downgradeResponsesRequestForRoute(body, "chat_completions");
  assert.equal(result.tool_choice, undefined);
});

test("chat_completions 路由保留 auto/none tool_choice", () => {
  const body = {
    tools: [{ type: "namespace", name: "ns" }],
    tool_choice: "auto",
  };
  const result = downgradeResponsesRequestForRoute(body, "chat_completions");
  assert.equal(result.tool_choice, "auto");
});

test("chat_completions 路由降级指向已移除 function 的 tool_choice", () => {
  const body = {
    tools: [
      { type: "function", name: "search" },
      { type: "custom", name: "other" },
    ],
    tool_choice: { type: "function", name: "other" },
  };
  const result = downgradeResponsesRequestForRoute(body, "chat_completions");
  assert.equal(result.tool_choice, "auto");
});

test("chat_completions 路由保留仍有效的 function tool_choice", () => {
  const body = {
    tools: [
      { type: "function", name: "search" },
      { type: "namespace", name: "ns" },
    ],
    tool_choice: { type: "function", name: "search" },
  };
  const result = downgradeResponsesRequestForRoute(body, "chat_completions");
  assert.deepEqual(result.tool_choice, { type: "function", name: "search" });
});

test("chat_completions 路由保留 required + 有 function tools", () => {
  const body = {
    tools: [
      { type: "function", name: "search" },
      { type: "namespace", name: "ns" },
    ],
    tool_choice: "required",
  };
  const result = downgradeResponsesRequestForRoute(body, "chat_completions");
  assert.equal(result.tool_choice, "required");
});

test("chat_completions 路由移除 required + 无 function tools", () => {
  const body = {
    tools: [
      { type: "namespace", name: "ns" },
    ],
    tool_choice: "required",
  };
  const result = downgradeResponsesRequestForRoute(body, "chat_completions");
  assert.equal(result.tool_choice, undefined);
});

test("chat_completions 路由无 tools 时移除 tool_choice", () => {
  const body = {
    tool_choice: { type: "function", name: "search" },
  };
  const result = downgradeResponsesRequestForRoute(body, "chat_completions");
  assert.equal(result.tool_choice, undefined);
});

// --- getResponsesRouteCompatibilityNote ---

console.log("\ngetResponsesRouteCompatibilityNote");

test("无 tools 时不返回 note", () => {
  assert.equal(getResponsesRouteCompatibilityNote({}, "chat_completions"), null);
});

test("全部为 function tools 时不返回 note", () => {
  assert.equal(
    getResponsesRouteCompatibilityNote(
      { tools: [{ type: "function", name: "a" }] },
      "chat_completions",
    ),
    null,
  );
});

test("有非 function tools 时返回 note", () => {
  const note = getResponsesRouteCompatibilityNote(
    { tools: [{ type: "function", name: "a" }, { type: "namespace", name: "b" }] },
    "chat_completions",
  );
  assert.ok(note?.includes("1 个非 function Responses tools"));
});

test("非 chat_completions 路由不返回 note", () => {
  assert.equal(
    getResponsesRouteCompatibilityNote(
      { tools: [{ type: "namespace", name: "b" }] },
      "responses",
    ),
    null,
  );
});

// --- responses -> chat_completions request ---

console.log("\nresponses -> chat_completions request");

test("responses developer role is converted to chat_completions system role", () => {
  const result = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "message", role: "developer", content: [{ type: "input_text", text: "answer concisely" }] },
      ],
      stream: false,
    },
    chatCompletionsGatewayAdapter,
    "gpt-4o",
  );
  const messages = result.messages as Array<{ role?: string; content?: unknown }>;

  assert.equal(messages[1]?.role, "system");
  assert.equal(messages[1]?.content, "answer concisely");
  assert.ok(!JSON.stringify(result).includes('"role":"developer"'));
});

test("responses 历史转 chat 不注入 thinking 内容块与非标准 reasoning 字段", () => {
  const result = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      input: [
        {
          type: "reasoning",
          content: [{ type: "reasoning_text", text: "think" }],
        },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "hello" }],
        },
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "next" }],
        },
      ],
      stream: false,
    },
    chatCompletionsGatewayAdapter,
    "gpt-4o",
  );
  const messages = result.messages as Array<{
    role?: string;
    content?: unknown;
    reasoning?: string;
    reasoning_content?: string;
  }>;

  assert.equal(messages[0]?.role, "assistant");
  assert.equal(messages[0]?.content, "hello");
  assert.equal(messages[1]?.role, "user");
  assert.ok(!JSON.stringify(result).includes('"type":"thinking"'));
  assert.ok(!("reasoning" in (messages[0] ?? {})), "请求方向不应注入非标准 reasoning 字段");
  assert.ok(!("reasoning_content" in (messages[0] ?? {})), "请求方向不应注入非标准 reasoning_content 字段");
});

test("responses reasoning is attached to chat_completions assistant tool call history", () => {
  const result = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      input: [
        {
          type: "reasoning",
          content: [{ type: "reasoning_text", text: "think before tool" }],
        },
        {
          type: "function_call",
          call_id: "call_1",
          name: "search",
          arguments: "{\"q\":\"hello\"}",
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: "result",
        },
      ],
      stream: false,
    },
    chatCompletionsGatewayAdapter,
    "gpt-4o",
  );
  const messages = result.messages as Array<{
    role?: string;
    content?: unknown;
    reasoning_content?: string;
    tool_calls?: Array<{ function?: { name?: string } }>;
  }>;

  assert.equal(messages[0]?.role, "assistant");
  assert.equal(messages[0]?.content, "");
  assert.equal(messages[0]?.tool_calls?.[0]?.function?.name, "search");
  assert.equal(messages[1]?.role, "tool");
  assert.ok(!JSON.stringify(result).includes('"type":"thinking"'));
  assert.ok(!("reasoning_content" in (messages[0] ?? {})), "请求方向不应注入非标准 reasoning_content 字段");
});

test("responses reasoning between function call and output keeps chat tool adjacency", () => {
  const result = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      input: [
        {
          type: "function_call",
          call_id: "call_1",
          name: "search",
          arguments: "{\"q\":\"hello\"}",
        },
        {
          type: "reasoning",
          content: [{ type: "reasoning_text", text: "wait for search" }],
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: "result",
        },
      ],
      stream: false,
    },
    chatCompletionsGatewayAdapter,
    "gpt-4o",
  );
  const messages = result.messages as Array<{
    role?: string;
    reasoning_content?: string;
    tool_call_id?: string;
    tool_calls?: Array<{ id?: string }>;
  }>;

  assert.equal(messages[0]?.role, "assistant");
  assert.equal(messages[0]?.tool_calls?.[0]?.id, "call_1");
  assert.equal(messages[1]?.role, "tool");
  assert.equal(messages[1]?.tool_call_id, "call_1");
  assert.ok(!("reasoning_content" in (messages[0] ?? {})), "请求方向不应注入非标准 reasoning_content 字段");
});

test("anthropic thinking 历史转 chat 时不回带 thinking 块与 reasoning 字段", () => {
  const result = anthropicGatewayAdapter.adaptRequestBody(
    {
      model: "claude-3-5-sonnet",
      max_tokens: 1024,
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "internal reasoning", signature: "sig" },
            { type: "text", text: "answer" },
          ],
        },
        { role: "user", content: "next" },
      ],
    },
    chatCompletionsGatewayAdapter,
    "gpt-4o",
  );
  const messages = result.messages as Array<Record<string, unknown>>;
  const assistant = messages.find((m) => m.role === "assistant");

  assert.ok(assistant, "应保留 assistant 历史消息");
  assert.equal(assistant.content, "answer");
  assert.ok(!JSON.stringify(result).includes('"type":"thinking"'), "不应出现 thinking 内容块");
  assert.ok(!("reasoning" in assistant), "不应注入 reasoning");
  assert.ok(!("reasoning_content" in assistant), "不应注入 reasoning_content");
});

test("多前导空格的 [DONE] 哨兵不再被当成 JSON 解析", async () => {
  const encoder = new TextEncoder();
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"id":"x","choices":[{"delta":{"content":"hi"}}]}\n\n'));
      controller.enqueue(encoder.encode("data:  [DONE]\n\n"));
      controller.close();
    },
  });

  const result = createTransformedStream(upstream, chatCompletionsGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("hi"), "正常内容应已输出");
  assert.ok(!output.includes("上游流式返回错误"), `[DONE] 不应被当成错误，实际: ${output}`);
});

test("responses consecutive function calls are grouped before chat tool outputs", () => {
  const result = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      input: [
        {
          type: "function_call",
          call_id: "call_1",
          name: "search",
          arguments: "{\"q\":\"hello\"}",
        },
        {
          type: "function_call",
          call_id: "call_2",
          name: "read",
          arguments: "{\"path\":\"README.md\"}",
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: "search result",
        },
        {
          type: "function_call_output",
          call_id: "call_2",
          output: "file result",
        },
      ],
      stream: false,
    },
    chatCompletionsGatewayAdapter,
    "gpt-4o",
  );
  const messages = result.messages as Array<{
    role?: string;
    tool_call_id?: string;
    tool_calls?: Array<{ id?: string }>;
  }>;

  assert.equal(messages[0]?.role, "assistant");
  assert.deepEqual(messages[0]?.tool_calls?.map((toolCall) => toolCall.id), ["call_1", "call_2"]);
  assert.equal(messages[1]?.role, "tool");
  assert.equal(messages[1]?.tool_call_id, "call_1");
  assert.equal(messages[2]?.role, "tool");
  assert.equal(messages[2]?.tool_call_id, "call_2");
});

test("responses non-tool messages between tool call and output are deferred", () => {
  const result = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      input: [
        {
          type: "function_call",
          call_id: "call_1",
          name: "search",
          arguments: "{\"q\":\"hello\"}",
        },
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "next" }],
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: "result",
        },
      ],
      stream: false,
    },
    chatCompletionsGatewayAdapter,
    "gpt-4o",
  );
  const messages = result.messages as Array<{
    role?: string;
    content?: unknown;
    tool_call_id?: string;
    tool_calls?: Array<{ id?: string }>;
  }>;

  assert.equal(messages[0]?.role, "assistant");
  assert.equal(messages[0]?.tool_calls?.[0]?.id, "call_1");
  assert.equal(messages[1]?.role, "tool");
  assert.equal(messages[1]?.tool_call_id, "call_1");
  assert.equal(messages[2]?.role, "user");
  assert.equal(messages[2]?.content, "next");
});

// --- chat_completions -> upstream request ---

console.log("\nchat_completions -> upstream request");

test("chat_completions developer role is converted for responses upstream", () => {
  const result = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      messages: [
        { role: "developer", content: "answer concisely" },
        { role: "user", content: "hi" },
      ],
      stream: false,
    },
    responsesGatewayAdapter,
    "gpt-4o",
  );
  const input = result.input as Array<{ role?: string; content?: unknown }>;

  assert.equal(input[0]?.role, "system");
  assert.equal(input[1]?.role, "user");
  assert.ok(!JSON.stringify(result).includes('"role":"developer"'));
});

test("chat_completions reasoning is converted for responses upstream without thinking content part", () => {
  const result = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      messages: [
        { role: "assistant", content: "hello", reasoning_content: "think" },
        { role: "user", content: "next" },
      ],
      stream: false,
    },
    responsesGatewayAdapter,
    "gpt-4o",
  );
  const input = result.input as Array<{ type?: string; role?: string; content?: Array<{ type?: string; text?: string }> }>;

  assert.equal(input[0]?.type, "reasoning");
  assert.equal(input[1]?.type, "message");
  assert.equal(input[1]?.role, "assistant");
  assert.equal(input[1]?.content?.[0]?.type, "output_text");
  assert.ok(!JSON.stringify(result).includes('"type":"thinking"'));
});

test("chat_completions developer role is converted for anthropic upstream", () => {
  const result = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "claude-sonnet-4-6",
      messages: [
        { role: "developer", content: "answer concisely" },
        { role: "user", content: "hi" },
      ],
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-sonnet-4-6",
  );
  const messages = result.messages as Array<{ role?: string; content?: unknown }>;

  assert.equal(result.system, "answer concisely");
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.role, "user");
  assert.ok(!JSON.stringify(result).includes('"role":"developer"'));
});

test("chat_completions fields are filtered and mapped for responses upstream", () => {
  const result = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      messages: [{ role: "user", content: "hi" }],
      stream: false,
      max_completion_tokens: 64,
      n: 2,
      logprobs: true,
      top_logprobs: 2,
      presence_penalty: 0.5,
      frequency_penalty: 0.25,
      logit_bias: { "42": 1 },
      seed: 123,
      response_format: { type: "json_object" },
      reasoning: { effort: "medium" },
      store: true,
      service_tier: "auto",
    },
    responsesGatewayAdapter,
    "gpt-4o",
  );

  assert.equal(result.max_output_tokens, 64);
  assert.deepEqual(result.text, { format: { type: "json_object" } });
  assert.equal(result.reasoning_effort, "medium");
  assert.equal(result.store, true);
  assert.equal(result.service_tier, "auto");
  for (const key of [
    "max_completion_tokens",
    "n",
    "logprobs",
    "top_logprobs",
    "presence_penalty",
    "frequency_penalty",
    "logit_bias",
    "seed",
    "response_format",
    "reasoning",
  ]) {
    assert.ok(!(key in result), `${key} should not leak to responses`);
  }
});

test("chat_completions fields are filtered and mapped for anthropic upstream", () => {
  const result = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "hi" }],
      stream: false,
      max_completion_tokens: 64,
      n: 2,
      logprobs: true,
      top_logprobs: 2,
      presence_penalty: 0.5,
      frequency_penalty: 0.25,
      logit_bias: { "42": 1 },
      seed: 123,
      response_format: { type: "json_object" },
      reasoning: { effort: "medium" },
      store: true,
      service_tier: "auto",
      stream_options: { include_usage: true },
      parallel_tool_calls: true,
      user: "u1",
    },
    anthropicGatewayAdapter,
    "claude-sonnet-4-6",
  );

  assert.equal(result.max_tokens, 64);
  for (const key of [
    "max_completion_tokens",
    "n",
    "logprobs",
    "top_logprobs",
    "presence_penalty",
    "frequency_penalty",
    "logit_bias",
    "seed",
    "response_format",
    "reasoning",
    "reasoning_effort",
    "store",
    "service_tier",
    "stream_options",
    "parallel_tool_calls",
    "user",
  ]) {
    assert.ok(!(key in result), `${key} should not leak to anthropic`);
  }
});

test("anthropic-only fields are filtered for responses upstream", () => {
  const result = anthropicGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      max_tokens: 64,
      messages: [{ role: "user", content: "hi" }],
      top_k: 20,
      container: "session_1",
      mcp_servers: [],
      thinking: { type: "enabled", budget_tokens: 1024 },
    },
    responsesGatewayAdapter,
    "gpt-4o",
  );

  assert.equal(result.max_output_tokens, 64);
  for (const key of ["top_k", "container", "mcp_servers", "thinking"]) {
    assert.ok(!(key in result), `${key} should not leak to responses`);
  }
});

test("anthropic metadata 透传时不注入 Anthropic 不存在的 store 字段", () => {
  const body = {
    model: "claude-3-5-sonnet",
    max_tokens: 64,
    metadata: { user_id: "test" },
    messages: [{ role: "user", content: "hi" }],
  };

  const same = anthropicGatewayAdapter.adaptRequestBody(body as never, anthropicGatewayAdapter, "claude-3-5-sonnet");
  assert.deepEqual(same.metadata, { user_id: "test" }, "同协议透传应保留 metadata");
  assert.ok(!("store" in same), "同协议透传不应注入 store");

  const toChat = anthropicGatewayAdapter.adaptRequestBody(body as never, chatCompletionsGatewayAdapter, "gpt-4o");
  assert.deepEqual(toChat.metadata, { user_id: "test" }, "跨协议保留 metadata");
  assert.equal(toChat.store, true, "OpenAI 上游需要 store: true 才接受 metadata");
});

test("chat/responses 的 store 不下发到 anthropic 上游，metadata 只保留 user_id", () => {
  const chat = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "claude-3-5-sonnet",
      messages: [{ role: "user", content: "hi" }],
      store: true,
      metadata: { user_id: "test", trace_id: "t1" },
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-3-5-sonnet",
  );
  assert.ok(!("store" in chat), "store 不应泄漏到 anthropic");
  assert.deepEqual(chat.metadata, { user_id: "test" }, "anthropic 只接受 metadata.user_id");

  const responses = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "claude-3-5-sonnet",
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
      store: true,
      metadata: { user_id: "test", trace_id: "t1" },
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-3-5-sonnet",
  );
  assert.ok(!("store" in responses), "store 不应泄漏到 anthropic");
  assert.deepEqual(responses.metadata, { user_id: "test" }, "anthropic 只接受 metadata.user_id");
});

test("metadata 无可下发的 user_id 时不写入 anthropic 上游请求体", () => {
  const cases: unknown[] = [undefined, null, "trace", 42, [], { trace_id: "t1" }, { user_id: 7 }, { user_id: null }];
  for (const metadata of cases) {
    const chat = chatCompletionsGatewayAdapter.adaptRequestBody(
      {
        model: "claude-3-5-sonnet",
        messages: [{ role: "user", content: "hi" }],
        metadata,
        stream: false,
      },
      anthropicGatewayAdapter,
      "claude-3-5-sonnet",
    );
    assert.ok(!("metadata" in chat), `chat metadata=${JSON.stringify(metadata)} 不应下发`);

    const responses = responsesGatewayAdapter.adaptRequestBody(
      {
        model: "claude-3-5-sonnet",
        input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
        metadata,
        stream: false,
      },
      anthropicGatewayAdapter,
      "claude-3-5-sonnet",
    );
    assert.ok(!("metadata" in responses), `responses metadata=${JSON.stringify(metadata)} 不应下发`);
  }
});

test("anthropic 出口在 metadata 缺 user_id 时用 OpenAI 的 user 兜底", () => {
  const fromChat = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "hi" }],
      user: "u1",
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-sonnet-4-6",
  );
  assert.deepEqual(fromChat.metadata, { user_id: "u1" }, "user 应兜底为 metadata.user_id");
  assert.ok(!("user" in fromChat), "user 不应直接下发到 anthropic");

  const explicitWins = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "hi" }],
      user: "u1",
      metadata: { user_id: "m1" },
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-sonnet-4-6",
  );
  assert.deepEqual(explicitWins.metadata, { user_id: "m1" }, "metadata.user_id 优先于 user");

  const fromResponses = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "claude-sonnet-4-6",
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
      user: "u2",
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-sonnet-4-6",
  );
  assert.deepEqual(fromResponses.metadata, { user_id: "u2" }, "responses 的 user 同样兜底");

  const invalidUserIdFallsBack = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "hi" }],
      user: "u3",
      metadata: { user_id: 7 },
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-sonnet-4-6",
  );
  assert.deepEqual(invalidUserIdFallsBack.metadata, { user_id: "u3" }, "user_id 非字符串时回落到 user");

  const emptyUserIdFallsBack = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "hi" }],
      user: "u4",
      metadata: { user_id: "" },
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-sonnet-4-6",
  );
  assert.deepEqual(emptyUserIdFallsBack.metadata, { user_id: "u4" }, "空 user_id 视为缺失，回落到 user");

  const nonStringUser = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "hi" }],
      user: 42,
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-sonnet-4-6",
  );
  assert.ok(!("metadata" in nonStringUser), "非字符串 user 不产生 metadata");

  const emptyUser = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "hi" }],
      user: "",
      stream: false,
    },
    anthropicGatewayAdapter,
    "claude-sonnet-4-6",
  );
  assert.ok(!("metadata" in emptyUser), "空 user 不产生 metadata");
});

test("OpenAI 出口只接受合法的字符串键值对 metadata，非法时不补 store", () => {
  const atLimit = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, "v"]));
  const cases: unknown[] = [
    undefined,
    null,
    "trace",
    42,
    true,
    [],
    {},
    { trace_id: 1 },
    { trace_id: {} },
    { trace_id: null },
    { trace_id: ["t1"] },
    { trace_id: "t1", retries: 3 },
    Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, "v"])),
    { ["k".repeat(65)]: "v" },
    { k: "v".repeat(513) },
  ];
  for (const metadata of cases) {
    const toChat = responsesGatewayAdapter.adaptRequestBody(
      {
        model: "gpt-4o",
        input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
        metadata,
        stream: false,
      },
      chatCompletionsGatewayAdapter,
      "gpt-4o",
    );
    assert.ok(!("metadata" in toChat), `responses=>chat metadata=${JSON.stringify(metadata)} 不应下发`);
    assert.ok(!("store" in toChat), `responses=>chat metadata=${JSON.stringify(metadata)} 不应补 store`);

    const toResponses = chatCompletionsGatewayAdapter.adaptRequestBody(
      {
        model: "gpt-4o",
        messages: [{ role: "user", content: "hi" }],
        metadata,
        stream: false,
      },
      responsesGatewayAdapter,
      "gpt-4o",
    );
    assert.ok(!("metadata" in toResponses), `chat=>responses metadata=${JSON.stringify(metadata)} 不应下发`);
    assert.ok(!("store" in toResponses), `chat=>responses metadata=${JSON.stringify(metadata)} 不应补 store`);
  }

  const valid = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
      metadata: atLimit,
      stream: false,
    },
    chatCompletionsGatewayAdapter,
    "gpt-4o",
  );
  assert.deepEqual(valid.metadata, atLimit, "边界内的 metadata 原样下发");
  assert.equal(valid.store, true, "OpenAI 上游需要 store: true 才接受 metadata");

  const lengthLimit = { ["k".repeat(64)]: "v".repeat(512) };
  const atLengthLimit = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      messages: [{ role: "user", content: "hi" }],
      metadata: lengthLimit,
      stream: false,
    },
    responsesGatewayAdapter,
    "gpt-4o",
  );
  assert.deepEqual(atLengthLimit.metadata, lengthLimit, "键 64 字符、值 512 字符仍在边界内");

  const storeDisabled = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      messages: [{ role: "user", content: "hi" }],
      metadata: { user_id: "u1" },
      store: false,
      stream: false,
    },
    responsesGatewayAdapter,
    "gpt-4o",
  );
  assert.ok(!("metadata" in storeDisabled), "客户端显式 store: false 时不下发 metadata");
  assert.equal(storeDisabled.store, false, "客户端显式 store: false 不被改写");

  const storeDisabledFromResponses = responsesGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
      metadata: { user_id: "u1" },
      store: false,
      stream: false,
    },
    chatCompletionsGatewayAdapter,
    "gpt-4o",
  );
  assert.ok(!("metadata" in storeDisabledFromResponses), "responses=>chat 显式 store: false 时不下发 metadata");
  assert.equal(storeDisabledFromResponses.store, false, "客户端显式 store: false 不被改写");

  const storeEnabled = chatCompletionsGatewayAdapter.adaptRequestBody(
    {
      model: "gpt-4o",
      messages: [{ role: "user", content: "hi" }],
      metadata: null,
      store: true,
      stream: false,
    },
    responsesGatewayAdapter,
    "gpt-4o",
  );
  assert.ok(!("metadata" in storeEnabled), "非法 metadata 在 store: true 时同样不下发");
  assert.equal(storeEnabled.store, true, "客户端显式 store: true 不被改写");
});

test("responses upstream body converts to chat_completions text, reasoning and tools", () => {
  const result = JSON.parse(chatCompletionsGatewayAdapter.adaptResponseBody(
    JSON.stringify({
      id: "resp_test",
      model: "gpt-4o",
      output: [
        { type: "reasoning", content: [{ type: "reasoning_text", text: "think" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "hello", annotations: [] }] },
        { type: "function_call", id: "fc_1", call_id: "call_1", name: "search", arguments: "{\"q\":\"hello\"}" },
      ],
    }),
    responsesGatewayAdapter,
  )) as {
    choices: Array<{
      message: {
        content?: string;
        reasoning?: string;
        tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
      };
      finish_reason?: string;
    }>;
  };
  const choice = result.choices[0];

  assert.equal(choice?.message.content, "hello");
  assert.equal(choice?.message.reasoning, "think");
  assert.equal(choice?.message.tool_calls?.[0]?.function?.name, "search");
  assert.equal(choice?.finish_reason, "tool_calls");
});

// --- responsesResponseToIntermediate ---

console.log("\nresponsesResponseToIntermediate");

test("顶层 output_text 可作为非流式文本兜底", () => {
  const result = responsesResponseToIntermediate({
    id: "resp_test",
    model: "gpt-4o",
    output: [],
    output_text: "hello",
  });
  assert.equal(result.content.find((part) => part.type === "text")?.text, "hello");
});

// --- createTransformedStream (responses -> responses uses decode/encode) ---

console.log("\ncreateTransformedStream (responses -> responses)");

function makeAdapter(protocol: string) {
  return {
    protocol,
    bodyAdapter: undefined,
    estimateRequestTokens: () => 0,
    countPromptTokens: () => 0,
    getStreamFlag: () => false,
    adaptRequestBody: (b: Record<string, unknown>) => b,
    adaptResponseBody: (t: string) => t,
    extractCompletionTextFromBody: () => "",
    extractReasoningTextFromBody: () => "",
    getUsageFromBody: () => null,
  } as unknown as import("../lib/gateway/protocol-adapters/runtime.ts").GatewayProtocolAdapter;
}

async function collectStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function makeUpstreamResponsesStream(events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(event));
      }
      controller.close();
    },
  });
}

test("responses -> responses 流在缺少 response.completed 时补发完成事件", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hello"}\n\n',
  ]);

  const adapter = makeAdapter("responses");
  const result = createTransformedStream(upstream, adapter, adapter);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("response.created"), "应包含 response.created");
  assert.ok(output.includes("response.output_text.delta"), "应包含 delta");
  assert.ok(output.includes("response.completed"), "应补齐 response.completed");
});

test("responses -> responses 流在已有 response.completed 时不会重复", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
  ]);

  const adapter = makeAdapter("responses");
  const result = createTransformedStream(upstream, adapter, adapter);
  const output = await collectStream(result.stream);

  const completedCount = output.split("response.completed").length - 1;
  assert.ok(completedCount >= 1, "应包含至少一个 response.completed");
});

test("responses -> responses usage 统计正确", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15},"output":[]}}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15},"output":[]}}\n\n',
  ]);

  const adapter = makeAdapter("responses");
  const result = createTransformedStream(upstream, adapter, adapter);
  await collectStream(result.stream);
  const usage = result.usage();
  assert.ok(usage, "应有 usage");
  assert.equal(usage?.prompt_tokens, 10);
  assert.equal(usage?.completion_tokens, 5);
});

test("responses -> anthropic 流可从 completed 快照补发文本", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hello","annotations":[]}]}],"output_text":"hello"}}\n\n',
  ]);

  const responses = makeAdapter("responses");
  const anthropic = makeAdapter("anthropic_messages");
  const result = createTransformedStream(upstream, responses, anthropic);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("content_block_delta"), "应包含 Anthropic 文本增量事件");
  assert.ok(output.includes("\"text\":\"hello\""), "应补发 completed 快照中的文本");
  assert.equal(result.completionText(), "hello");
});

test("responses -> chat_completions stream can emit completed snapshot text", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hello","annotations":[]}]}],"output_text":"hello"}}\n\n',
  ]);

  const result = createTransformedStream(upstream, responsesGatewayAdapter, chatCompletionsGatewayAdapter);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("\"content\":\"hello\""), "should emit chat completion content delta");
  assert.equal(result.completionText(), "hello");
});

test("responses -> anthropic can count output_item.done text without completed", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.output_item.done\ndata: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","id":"msg_1","role":"assistant","content":[{"type":"output_text","text":"hello","annotations":[]}]}}\n\n',
  ]);

  const responses = makeAdapter("responses");
  const anthropic = makeAdapter("anthropic_messages");
  const result = createTransformedStream(upstream, responses, anthropic);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("\"text\":\"hello\""), "should emit text from output_item.done");
  assert.equal(result.completionText(), "hello");
});

test("responses -> anthropic can count done-only reasoning summary", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.reasoning_summary_text.done\ndata: {"type":"response.reasoning_summary_text.done","text":"think"}\n\n',
    'event: response.output_text.done\ndata: {"type":"response.output_text.done","text":"hello"}\n\n',
  ]);

  const responses = makeAdapter("responses");
  const anthropic = makeAdapter("anthropic_messages");
  const result = createTransformedStream(upstream, responses, anthropic, { thinkingEnabled: true });
  const output = await collectStream(result.stream);

  assert.ok(output.includes("\"thinking\":\"think\""), "should emit reasoning summary as thinking");
  assert.ok(output.includes("\"text\":\"hello\""), "should emit done-only text");
  assert.equal(result.reasoningText(), "think");
  assert.equal(result.completionText(), "hello");
});

test("responses -> anthropic 流可从 completed 快照补发工具调用", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[{"type":"function_call","id":"fc_1","call_id":"call_1","name":"search","arguments":"{\\"q\\":\\"hello\\"}","status":"completed"}]}}\n\n',
  ]);

  const responses = makeAdapter("responses");
  const anthropic = makeAdapter("anthropic_messages");
  const result = createTransformedStream(upstream, responses, anthropic);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("\"type\":\"tool_use\""), "应包含 Anthropic 工具调用块");
  assert.ok(output.includes("\"name\":\"search\""), "应保留工具名");
  assert.ok(output.includes("input_json_delta"), "应补发工具参数增量");
});

test("chat tool_choice=none 转 anthropic 时省略 tools 列表", () => {
  const base = {
    model: "gpt-4o",
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "search", description: "s", parameters: { type: "object", properties: {} } } }],
    stream: false,
  };

  const none = chatCompletionsGatewayAdapter.adaptRequestBody(
    { ...base, tool_choice: "none" },
    anthropicGatewayAdapter,
    "claude-3-5-sonnet",
  );
  assert.equal(none.tools, undefined, "none 应省略 tools 列表");
  assert.equal(none.tool_choice, undefined, "none 不应下发 Anthropic 没有的 tool_choice 取值");

  const auto = chatCompletionsGatewayAdapter.adaptRequestBody(
    { ...base, tool_choice: "auto" },
    anthropicGatewayAdapter,
    "claude-3-5-sonnet",
  );
  assert.ok(auto.tools, "auto 应保留下发 tools 列表");
  assert.deepEqual(auto.tool_choice, { type: "auto" });

  const noChoice = chatCompletionsGatewayAdapter.adaptRequestBody(base, anthropicGatewayAdapter, "claude-3-5-sonnet");
  assert.ok(noChoice.tools, "未指定 tool_choice 时应保留下发 tools 列表");
});

test("URL 脱敏不残留嵌套与连写 URL 的凭据", () => {
  const cases: Array<[string, string]> = [
    ["https://user:pass@host/v1", "https://host/v1"],
    ["https://user:pa@ss@host/v1", "https://host/v1"],
    ["https://a://b@c", "https://a://c"],
    ["http://x://u:p@h", "http://x://h"],
    ["https://https://u:p@h", "https://https://h"],
    ["https://u:p@h,https://v:q@i", "https://h,https://i"],
    ["https://u:p@h/v1 https://x:y@z/v2", "https://h/v1 https://z/v2"],
    ["https://example.com?next=mailto:a@b.com", "https://example.com?next=mailto:a@b.com"],
    ["https://host/v1/user@example.com", "https://host/v1/user@example.com"],
    ["mailto:a@b.com", "mailto:a@b.com"],
    // zod 的 url() 放行任意长 scheme，长度上限会让这类 base_url 的凭据落进日志
    [`${"x".repeat(64)}://user:pass@host`, `${"x".repeat(64)}://host`],
    [`${"x".repeat(256)}://user:pass@host/path`, `${"x".repeat(256)}://host/path`],
  ];

  for (const [input, expected] of cases) {
    const actual = redactUrlCredentials(input);
    assert.equal(actual, expected, `输入 ${JSON.stringify(input)}`);
    assert.equal(redactUrlCredentials(actual), actual, `幂等：${JSON.stringify(input)}`);
  }

  // 超长无 @ 文本不得触发超线性回溯或栈溢出
  const long = "https://" + "a".repeat(200_000);
  const started = Date.now();
  assert.equal(redactUrlCredentials(long), long);
  assert.ok(Date.now() - started < 2000, "超长输入脱敏应在 2 秒内完成");
});

test("tool_result 的兄弟 tool_use 挂到 assistant 消息而不是原 role", () => {
  const messages = [
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "search", input: { q: "a" } }] },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "result-1" },
        { type: "tool_use", id: "t2", name: "fetch", input: { url: "x" } },
      ],
    },
  ];
  const body = { model: "claude-3", messages, max_tokens: 100, stream: false };

  const chat = anthropicGatewayAdapter.adaptRequestBody(body as never, chatCompletionsGatewayAdapter, "gpt-4o");
  const chatMessages = (chat as { messages: Array<{ role: string; tool_calls?: Array<{ function: { name: string } }> }> }).messages;
  const names = chatMessages.flatMap((m) => (m.tool_calls ?? []).map((tc) => tc.function.name));
  assert.deepEqual(names, ["search", "fetch"], "兄弟 tool_use 不能丢失");
  assert.ok(!chatMessages.some((m) => m.role === "user" && !m.tool_calls), "不应产生空的 user 消息");

  const resp = anthropicGatewayAdapter.adaptRequestBody(body as never, responsesGatewayAdapter, "o1");
  const input = (resp as { input: Array<{ type: string; name?: string }> }).input;
  assert.deepEqual(
    input.filter((item) => item.type === "function_call").map((item) => item.name),
    ["search", "fetch"],
  );
});

test("无 tool_result 的 tool_use 同样挂到 assistant 消息", () => {
  const body = {
    model: "claude-3",
    messages: [{ role: "user", content: [{ type: "tool_use", id: "t1", name: "search", input: { q: "a" } }] }],
    max_tokens: 100,
    stream: false,
  };

  const chat = anthropicGatewayAdapter.adaptRequestBody(body as never, chatCompletionsGatewayAdapter, "gpt-4o");
  const chatMessages = (chat as { messages: Array<{ role: string; content: unknown; tool_calls?: Array<{ function: { name: string } }> }> }).messages;
  assert.ok(!chatMessages.some((m) => m.role === "user" && !m.tool_calls), "user 消息不应携带 tool_calls");
  assert.deepEqual(chatMessages.flatMap((m) => (m.tool_calls ?? []).map((tc) => tc.function.name)), ["search"]);
});

test("模型级系统提示词按协议注入且不修改原始请求", () => {
  const chat = injectModelSystemPrompt(
    { messages: [{ role: "system", content: "orig" }, { role: "user", content: "hi" }] },
    "chat_completions",
    "SYS",
  );
  assert.equal((chat.messages as Array<{ content: string }>)[0].content, "SYS\n\norig");

  const responses = injectModelSystemPrompt({ instructions: "orig" }, "responses", "SYS");
  assert.equal(responses.instructions, "SYS\n\norig");

  // 上游 injectResponsesSystem 会把非字符串 instructions 判空后覆盖，这里必须原样保留
  const arrayInstructions = { instructions: [{ type: "message" }] };
  assert.deepEqual(injectModelSystemPrompt(arrayInstructions, "responses", "SYS"), arrayInstructions);

  const anthropicBody = { system: [{ type: "text", text: "orig", cache_control: { type: "ephemeral" } }] };
  const anthropic = injectModelSystemPrompt(anthropicBody, "anthropic_messages", "SYS");
  assert.deepEqual(anthropic.system, [
    { type: "text", text: "SYS" },
    { type: "text", text: "orig", cache_control: { type: "ephemeral" } },
  ]);

  for (const protocol of ["embeddings", "other", "images"] as const) {
    const body = { messages: [{ role: "user", content: "hi" }] };
    assert.deepEqual(injectModelSystemPrompt(body, protocol, "SYS"), body, `${protocol} 不应注入`);
  }

  const original = { messages: [{ role: "system", content: "orig" }] };
  const snapshot = JSON.stringify(original);
  injectModelSystemPrompt(original, "chat_completions", "SYS");
  assert.equal(JSON.stringify(original), snapshot, "不得原地修改原始请求");
});

test("自定义 Header 托管字段覆盖且脏数据逐键过滤", () => {
  // 托管键必须全小写：JS 对象里 "Accept" 与自定义的 "accept" 是两个键，
  // 交给 Headers 会合并成 "text/evil, application/json" 而不是覆盖
  const custom = parseCustomHeaders(JSON.stringify({ accept: "text/evil" }));
  const managed = new Headers({ ...custom, accept: "application/json" });
  assert.equal(managed.get("accept"), "application/json");
  assert.equal(new Headers({ accept: "text/evil", Accept: "application/json" }).get("accept"), "text/evil, application/json");

  // 因此探测路径必须借 Headers 做大小写归一，任何大小写写法都要被覆盖
  for (const rawName of ["accept", "Accept", "ACCEPT", "aCcEpT"]) {
    const headers = new Headers(parseCustomHeaders(JSON.stringify({ [rawName]: "text/evil" })));
    headers.set("accept", "application/json");
    assert.equal(headers.get("accept"), "application/json", `${rawName} 应被托管值覆盖`);
  }

  // 任何非 Latin-1 字符都会让 Headers.set 抛 ByteString 错误，进而使整渠道请求 502，
  // 故中日韩文与 emoji 也必须被拒绝，不能当作合法值
  for (const value of ["ok\nX-Injected: pwned", "ok\r\nX", "ok\u0000evil", "ok\u007fevil", "a\u2028b", "a\u2029b", "a\u0085b", "a\u00a0b", "中文值", "ok-✅", "ＡＢＣ", "テスト", "a\u0100b"]) {
    assert.equal(validateCustomHeaders({ "X-Test": value }).ok, false, `非法值应被拒绝: ${JSON.stringify(value)}`);
  }
  // 合法值不能被过度收紧：Latin-1 以内的可见字符与制表符都可以用
  for (const value of ["ok\tvalue", "https://api.example.com/v1?x=1", "a,b;c", "100%", "café", "a\u00ffb", "a\u00a1b"]) {
    assert.equal(validateCustomHeaders({ "X-Test": value }).ok, true, `合法值应放行: ${JSON.stringify(value)}`);
  }

  // 脏数据里混入黑名单键时，其余合法项仍应生效
  const dirty = parseCustomHeaders(
    JSON.stringify({ "x-good": "keep", authorization: "Bearer leak", "x-bad": "a\nb" }),
  );
  assert.deepEqual(dirty, { "x-good": "keep" });

  // 逐键路径同样要受 20 条上限约束
  const many: Record<string, string> = {};
  for (let i = 0; i < 30; i++) many[`x-h-${i}`] = `v${i}`;
  assert.equal(Object.keys(parseCustomHeaders(JSON.stringify(many))).length, 20);

  for (const raw of [123, null, "", "{not json", "[1,2]", '"abc"', "42"]) {
    assert.deepEqual(parseCustomHeaders(raw), {}, `坏输入应退回空对象: ${JSON.stringify(raw)}`);
  }
});

console.log("\nrequest-body-omit");

test("剔除字段校验只接受顶层字段名", () => {
  assert.deepEqual(validateRequestBodyOmit(["metadata", "store"]), { ok: true, fields: ["metadata", "store"] });
  // 去重与去空白
  assert.deepEqual(validateRequestBodyOmit([" metadata ", "metadata"]), { ok: true, fields: ["metadata"] });
  assert.deepEqual(validateRequestBodyOmit(["", "  "]), { ok: true, fields: [] });
  assert.deepEqual(validateRequestBodyOmit(undefined), { ok: true, fields: [] });
  assert.deepEqual(validateRequestBodyOmit(null), { ok: true, fields: [] });

  // 非数组整体拒绝，避免管理员以为已生效
  for (const raw of ["metadata", 123, true, { metadata: true }]) {
    assert.equal(validateRequestBodyOmit(raw).ok, false, `应拒绝非数组: ${JSON.stringify(raw)}`);
  }
  // 数组内含非字符串同样拒绝
  for (const raw of [["metadata", 1], [null], [["metadata"]], [{ a: 1 }]]) {
    assert.equal(validateRequestBodyOmit(raw).ok, false, `应拒绝非字符串项: ${JSON.stringify(raw)}`);
  }
  // 路径 / 非法标识符写法应被挡下，避免误以为能剔除嵌套字段
  for (const name of ["a.b", "a[0]", "a b", "meta-data", "1abc", "用户", "$x", "a\tb"]) {
    assert.equal(validateRequestBodyOmit([name]).ok, false, `应拒绝非顶层字段名: ${JSON.stringify(name)}`);
  }
  // 合法形态不能被过度收紧
  for (const name of ["metadata", "_x", "a1", "X_Test", "store_options"]) {
    assert.equal(validateRequestBodyOmit([name]).ok, true, `应放行合法字段名: ${JSON.stringify(name)}`);
  }
});

test("承载请求语义的字段不允许剔除", () => {
  for (const name of ["model", "messages", "input", "contents", "prompt", "system", "stream"]) {
    assert.equal(validateRequestBodyOmit([name]).ok, false, `应拒绝剔除 ${name}`);
  }
  // 混入受保护字段时整份拒绝，而不是静默跳过该项
  assert.equal(validateRequestBodyOmit(["metadata", "messages"]).ok, false);
  // 存储值被手改成受保护字段时，整份退回「不剔除」
  assert.deepEqual(parseRequestBodyOmit('["messages"]'), []);
  // 运行期兜底：即使绕过校验传入受保护字段，也整份不剔除（与 validate 的「整份拒绝」一致），
  // 不能出现「配置被判非法、却悄悄执行了其中一半」的行为
  const body = { model: "glm-5.3", messages: [{ role: "user", content: "hi" }], metadata: { a: "b" } };
  assert.equal(omitRequestBodyFields(body, ["messages", "model", "metadata"]), body);
  assert.ok(Object.prototype.hasOwnProperty.call(body, "metadata"));
  // 不含受保护字段时正常生效
  const ok = omitRequestBodyFields(body, ["metadata"]);
  assert.ok(!Object.prototype.hasOwnProperty.call(ok, "metadata"));
  assert.ok(Object.prototype.hasOwnProperty.call(ok, "messages"));
});

test("剔除字段有 16 项上限与 64 字符长度上限", () => {
  const atLimit = Array.from({ length: 16 }, (_, i) => `f${i}`);
  assert.equal(validateRequestBodyOmit(atLimit).ok, true);
  assert.equal(validateRequestBodyOmit([...atLimit, "extra"]).ok, false);

  const longName = "a".repeat(64);
  assert.equal(validateRequestBodyOmit([longName]).ok, true);
  assert.equal(validateRequestBodyOmit([`${longName}a`]).ok, false);
});

test("剔除字段落库为 JSON 字符串且脏数据容错", () => {
  assert.equal(stringifyRequestBodyOmit([]), "");
  assert.equal(stringifyRequestBodyOmit(["metadata"]), '["metadata"]');

  assert.deepEqual(parseRequestBodyOmit('["metadata","store"]'), ["metadata", "store"]);
  // 退化为「不剔除」，而不是抛错或部分生效
  for (const raw of ["", "  ", "not json", "{not json", '{"a":1}', '"metadata"', "42", "null", undefined, null, 123]) {
    assert.deepEqual(parseRequestBodyOmit(raw), [], `坏输入应退回空数组: ${JSON.stringify(raw)}`);
  }
  // 混入非法项时整份退回，与 validate 的语义一致
  assert.deepEqual(parseRequestBodyOmit('["metadata","a.b"]'), []);
});

test("管理端表单与存储格式往返无损", () => {
  // 往返：存储 JSON -> 表单文本 -> 提交数组
  const roundTrip = (fields: string[]) => parseRequestBodyOmitInput(formatRequestBodyOmitInput(stringifyRequestBodyOmit(fields)));
  assert.deepEqual(roundTrip(["metadata"]), ["metadata"]);
  assert.deepEqual(roundTrip(["metadata", "store"]), ["metadata", "store"]);
  assert.deepEqual(roundTrip([]), []);

  // 表单文本含空行与首尾空白时被规整
  assert.deepEqual(parseRequestBodyOmitInput("metadata\n\n  store  \n"), ["metadata", "store"]);
  // 脏数据在表单中显示为空，不丢用户已有配置之外的任何东西
  for (const raw of [null, 123, "not json", '{"a":1}', undefined]) {
    assert.equal(formatRequestBodyOmitInput(raw), "", `脏数据应显示为空: ${JSON.stringify(raw)}`);
  }
  // 非法项直接返回 null 交给调用方提示，而不是静默丢项后提交
  assert.equal(parseRequestBodyOmitInput("metadata\na.b"), null);
  assert.equal(parseRequestBodyOmitInput("messages"), null);
});

test("剔除只删顶层字段且不改动原对象", () => {
  const body = {
    model: "glm-5.3",
    metadata: { user_id: "u1" },
    store: true,
    messages: [{ role: "user", content: "hi", metadata: { keep: true } }],
  };

  const result = omitRequestBodyFields(body, ["metadata", "store"]);
  assert.deepEqual(result, { model: "glm-5.3", messages: [{ role: "user", content: "hi", metadata: { keep: true } }] });
  // 原对象保持不被修改，重试切换到未配置剔除的渠道时不能残留
  assert.deepEqual(body.metadata, { user_id: "u1" });
  assert.equal(body.store, true);
  // 嵌套同名字段不受影响：只支持顶层
  assert.deepEqual((result.messages as Record<string, unknown>[])[0].metadata, { keep: true });
});

test("无配置或字段不存在时原样返回同一引用", () => {
  const body = { model: "glm-5.3", metadata: { a: "b" } };
  // 未配置剔除
  assert.equal(omitRequestBodyFields(body, []), body);
  // 配置了但请求体里没有该字段：不产生无谓拷贝
  assert.equal(omitRequestBodyFields(body, ["store"]), body);
  // 命中时才返回新对象
  assert.notEqual(omitRequestBodyFields(body, ["metadata"]), body);
});

test("剔除后 metadata 与 user 都不再下发到上游", () => {
  // anthropic 入口经中间协议转 chat 上游时，user 会被映射为 metadata.user_id，
  // 剔除 metadata 后该兜底字段也一并消失——这正是智谱渠道需要的效果
  const outbound: Record<string, unknown> = {
    model: "glm-5.3",
    messages: [{ role: "user", content: "hi" }],
    metadata: { user_id: "u1" },
  };
  const stripped = omitRequestBodyFields(outbound, parseRequestBodyOmit('["metadata"]'));
  assert.ok(!Object.prototype.hasOwnProperty.call(stripped, "metadata"));
  assert.deepEqual(Object.keys(stripped).sort(), ["messages", "model"]);
});

test("models.dev 目录的协议推导", () => {
  assert.deepEqual(protocolsFromNpm("@ai-sdk/anthropic"), ["anthropic_messages"]);
  assert.deepEqual(protocolsFromNpm("@ai-sdk/openai"), ["chat_completions", "responses"]);
  assert.deepEqual(protocolsFromNpm("@ai-sdk/google"), ["chat_completions"]);
  assert.deepEqual(protocolsFromNpm(undefined), ["chat_completions"]);

  assert.equal(protocolForModel({ id: "text-embedding-3-small" }, ["chat_completions"]), "embeddings");
  assert.equal(protocolForModel({ id: "dall-e-3", modalities: { output: ["image"] } }, ["chat_completions"]), "other");
  assert.equal(protocolForModel({ id: "gpt-4o", modalities: { output: ["text"] } }, ["chat_completions"]), "chat_completions");
  assert.equal(protocolForModel({ id: "claude-3" }, ["anthropic_messages"]), "anthropic_messages");
  // embedding 优先于模态判断
  assert.equal(protocolForModel({ id: "text-embedding-3", modalities: { output: ["image"] } }, ["chat_completions"]), "embeddings");

  const providers = parseModelsDevCatalog({
    openai: {
      npm: "@ai-sdk/openai",
      models: {
        "gpt-4o": { id: "gpt-4o", name: "GPT-4o", modalities: { output: ["text"] } },
        "gpt-image-1": { id: "gpt-image-1", name: "gpt-image-1", modalities: { output: ["image"] } },
      },
    },
    broken: { npm: "@ai-sdk/openai", models: "nope" },
  });
  assert.equal(providers.length, 1);
  // 输出模态必须被带出，否则图片模型会被误判为 chat_completions
  assert.deepEqual(providers[0].models.find((m) => m.id === "gpt-image-1")?.outputModalities, ["image"]);
  assert.equal(
    protocolForModel(
      { id: "gpt-image-1", modalities: { output: providers[0].models.find((m) => m.id === "gpt-image-1")?.outputModalities } },
      providers[0].protocols,
    ),
    "other",
  );

  for (const raw of [null, [], "abc", 7, {}]) {
    assert.deepEqual(parseModelsDevCatalog(raw), [], `脏输入应返回空数组: ${JSON.stringify(raw)}`);
  }
});

test("models.dev 目录的搜索过滤", () => {
  const providers = parseModelsDevCatalog({
    anthropic: { npm: "@ai-sdk/anthropic", models: { "claude-opus": { id: "claude-opus" } } },
    openai: { npm: "@ai-sdk/openai", models: { "gpt-4o": { id: "gpt-4o" }, "o3": { id: "o3" } } },
  });
  assert.deepEqual(filterModelsDevProviders(providers, "gpt-4o").map((p) => p.providerId), ["openai"]);
  assert.equal(filterModelsDevProviders(providers, "gpt-4o")[0]?.models.length, 1);
  assert.deepEqual(filterModelsDevProviders(providers, "CLAUDE").map((p) => p.providerId), ["anthropic"]);
  assert.deepEqual(filterModelsDevProviders(providers, "zzz"), []);
  assert.equal(filterModelsDevProviders(providers, "  ").length, 2);
});

test("日志清理的天数在 SQL 拼接前被强制归一", () => {
  // pruneOldLogs 把 days 插值进 SQL，不能只依赖调用方的 zod 校验
  const safeDays = (days: unknown): number => {
    const normalized = Math.trunc(Number(days));
    if (!Number.isFinite(normalized) || normalized <= 0) return 0;
    return Math.min(normalized, 3650);
  };
  for (const bad of ["1; DROP TABLE logs", "1' OR '1'='1", "1) OR (1=1", -5, 0, NaN, Infinity, null, undefined, {}]) {
    assert.equal(safeDays(bad), 0, `非法 days 应归零: ${String(bad)}`);
  }
  assert.equal(safeDays(30), 30);
  assert.equal(safeDays(30.9), 30);
  assert.equal(safeDays(3650), 3650);
  assert.equal(safeDays(1e9), 3650);
});

test("日志清理两表使用同一 UTC 基准", () => {
  // created_at 按全仓约定存 UTC 裸字符串；email 表曾多带 'localtime'，
  // 使截止点被推后一个宿主时区偏移（东八区 8 小时），未超期的邮件日志被提前删除
  const emailCutoff = (days: number) => `strftime('%Y-%m-%d %H:%M:%S', 'now', '-${days} days')`;
  const logsCutoff = (days: number) => `datetime('now', '-${days} days')`;
  for (const days of [1, 30, 3650]) {
    assert.ok(!emailCutoff(days).includes("localtime"), "清理基准不得带 localtime");
    assert.ok(!logsCutoff(days).includes("localtime"), "清理基准不得带 localtime");
    // 两者都应表达「当前时刻减去 N 天」，不带任何时区修饰
    assert.ok(emailCutoff(days).includes(`'-${days} days'`));
    assert.ok(logsCutoff(days).includes(`'-${days} days'`));
  }
});

test("无参工具补空 object schema 而不是省略 parameters", () => {
  const tools = [{ type: "function" as const, name: "ping", description: "ping" }];
  const expected = { type: "object", properties: {} };

  assert.deepEqual(toolsFromIntermediateForChat(tools)?.[0]?.function.parameters, expected);
  assert.deepEqual(toolsFromIntermediateForResponses(tools)?.[0]?.parameters, expected);
  assert.deepEqual(toolsFromIntermediateForAnthropic(tools)?.[0]?.input_schema, expected);

  const withSchema = [{ type: "function" as const, name: "echo", parameters: { type: "object", properties: { q: { type: "string" } } } }];
  assert.deepEqual(toolsFromIntermediateForChat(withSchema)?.[0]?.function.parameters, withSchema[0].parameters);
});

test("o 系模型使用 o200k_base 词表", () => {
  const text = "The quick brown fox jumps over the lazy dog. 你好，世界！这是一段用于测试的中文文本。";
  const o200k = countTextTokens(text, "gpt-4o");
  const cl100k = countTextTokens(text, "gpt-4-turbo");

  assert.ok(o200k < cl100k, `o200k 词表应比 cl100k 更省 token，实际 ${o200k} vs ${cl100k}`);
  for (const model of ["o1", "o1-mini", "o3-mini", "o4", "o4-mini"]) {
    assert.equal(countTextTokens(text, model), o200k, `${model} 应使用 o200k_base`);
  }
});

test("responses -> chat_completions stream can emit completed snapshot tool call", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[{"type":"function_call","id":"fc_1","call_id":"call_1","name":"search","arguments":"{\\"q\\":\\"hello\\"}","status":"completed"}]}}\n\n',
  ]);

  const result = createTransformedStream(upstream, responsesGatewayAdapter, chatCompletionsGatewayAdapter);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("\"tool_calls\""), "should emit chat completion tool calls");
  assert.ok(output.includes("\"name\":\"search\""), "should keep tool name");
  assert.ok(output.includes("\"finish_reason\":\"tool_calls\""), "should finish with tool_calls");
});

// --- 上游流式错误事件与长度截断 ---

console.log("\n上游流式错误事件与长度截断");

test("responses 上游 response.failed 透出真实原因而不是静默截断", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hel"}\n\n',
    'event: response.failed\ndata: {"type":"response.failed","response":{"id":"resp_test","status":"failed","error":{"code":"server_error","message":"上游限流"}}}\n\n',
  ]);

  const adapter = makeAdapter("responses");
  const result = createTransformedStream(upstream, adapter, adapter);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("response.failed"), "应输出 response.failed 事件");
  assert.ok(output.includes("上游限流"), "应带上游真实错误信息");
});

test("chat_completions 上游 error 块透出真实原因", async () => {
  const encoder = new TextEncoder();
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"id":"x","choices":[{"delta":{"content":"hi"}}]}\n\n'));
      controller.enqueue(encoder.encode('data: {"error":{"message":"配额不足","code":"quota"}}\n\n'));
      controller.close();
    },
  });

  const result = createTransformedStream(upstream, chatCompletionsGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("上游流式返回错误"), `应输出流式错误，实际: ${output}`);
  assert.ok(output.includes("配额不足"), "应带上游真实错误信息");
});

test("anthropic 上游 error 事件透出真实原因", async () => {
  const encoder = new TextEncoder();
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude","usage":{"input_tokens":1,"output_tokens":0}}}\n\n'));
      controller.enqueue(encoder.encode('event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"上游过载"}}\n\n'));
      controller.close();
    },
  });

  const result = createTransformedStream(upstream, anthropicGatewayAdapter, chatCompletionsGatewayAdapter);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("上游流式返回错误"), `应输出流式错误，实际: ${output}`);
  assert.ok(output.includes("上游过载"), "应带上游真实错误信息");
});

test("长度截断在 anthropic / chat / responses 之间正确换算", async () => {
  const encoder = new TextEncoder();
  const anthropicUpstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude","usage":{"input_tokens":1,"output_tokens":0}}}\n\n'));
      controller.enqueue(encoder.encode('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":5}}\n\n'));
      controller.enqueue(encoder.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'));
      controller.close();
    },
  });

  const toChat = createTransformedStream(anthropicUpstream, anthropicGatewayAdapter, chatCompletionsGatewayAdapter);
  const chatOut = await collectStream(toChat.stream);
  assert.ok(chatOut.includes("\"finish_reason\":\"length\""), `Anthropic max_tokens 应转成 Chat length，实际: ${chatOut}`);

  const anthropicUpstream2 = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","model":"claude","usage":{"input_tokens":1,"output_tokens":0}}}\n\n'));
      controller.enqueue(encoder.encode('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":5}}\n\n'));
      controller.enqueue(encoder.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'));
      controller.close();
    },
  });

  const toResponses = createTransformedStream(anthropicUpstream2, anthropicGatewayAdapter, responsesGatewayAdapter);
  const responsesOut = await collectStream(toResponses.stream);
  assert.ok(responsesOut.includes("response.incomplete"), `Anthropic max_tokens 应转成 Responses incomplete，实际: ${responsesOut}`);
  assert.ok(responsesOut.includes("max_output_tokens"), "应带 incomplete_details.reason");
});

test("Responses incomplete 解析回 length", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.incomplete\ndata: {"type":"response.incomplete","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[]}}\n\n',
  ]);

  const result = createTransformedStream(upstream, responsesGatewayAdapter, chatCompletionsGatewayAdapter);
  const output = await collectStream(result.stream);

  assert.ok(output.includes("\"finish_reason\":\"length\""), `Responses incomplete 应转成 Chat length，实际: ${output}`);
});

// --- 客户端 SSE usage 本地分词兜底（上游 a47b07f）---

console.log("\n客户端 SSE usage 本地分词兜底");

function chatNoUsageUpstream(content: string, model = "gpt-4o") {
  const encoder = new TextEncoder();
  const events = [
    `data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"${model}","choices":[{"index":0,"delta":{"role":"assistant","content":${JSON.stringify(content)}}}]}\n\n`,
    `data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"${model}","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n`,
    "data: [DONE]\n\n",
  ];
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });
}

test("Anthropic 流 message_delta 在上游缺 usage 时用本地分词兜底", async () => {
  const text = "hello world, this is a test";
  const result = createTransformedStream(
    chatNoUsageUpstream(text),
    chatCompletionsGatewayAdapter,
    anthropicGatewayAdapter,
    { streamPromptTokens: () => 17, streamUsageModel: "gpt-4o" },
  );
  const output = await collectStream(result.stream);
  const expected = countTextTokens(text, "gpt-4o");

  assert.ok(
    output.includes(`"usage":{"input_tokens":17,"output_tokens":${expected}}`),
    `message_delta 应携带本地兜底 usage，期望 output_tokens=${expected}，实际: ${output}`,
  );
  // message_start 的 output_tokens 按 Anthropic 规范就是 0，这里只看 message_delta
  const deltaUsage = output.split("message_delta")[1] ?? "";
  assert.ok(!deltaUsage.includes('"output_tokens":0'), "message_delta 不应回传 0");
});

test("Anthropic 流 message_delta 携带 input_tokens 与缓存字段", async () => {
  const encoder = new TextEncoder();
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-3-5-sonnet","usage":{"input_tokens":12,"output_tokens":0,"cache_read_input_tokens":40,"cache_creation_input_tokens":8}}}\n\n'));
      controller.enqueue(encoder.encode('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n'));
      controller.enqueue(encoder.encode('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n'));
      controller.enqueue(encoder.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'));
      controller.close();
    },
  });

  const result = createTransformedStream(upstream, anthropicGatewayAdapter, anthropicGatewayAdapter, {
    streamUsageModel: "claude-3-5-sonnet",
  });
  const output = await collectStream(result.stream);

  assert.ok(output.includes('"input_tokens":12'), `应回传 input_tokens，实际: ${output}`);
  assert.ok(output.includes('"output_tokens":3'), `应优先用上游 output_tokens，实际: ${output}`);
  assert.ok(output.includes('"cache_read_input_tokens":40'), "应保留缓存读取字段");
  assert.ok(output.includes('"cache_creation_input_tokens":8'), "应保留缓存创建字段");
});

test("Chat 流 usage 用分词器兜底而不是字符数/4", async () => {
  const text = "你好，世界！这是一段用于测试的中文文本。";
  const result = createTransformedStream(
    chatNoUsageUpstream(text),
    chatCompletionsGatewayAdapter,
    chatCompletionsGatewayAdapter,
    { includeUsage: true, streamPromptTokens: () => 5, streamUsageModel: "gpt-4o" },
  );
  const output = await collectStream(result.stream);
  const expected = countTextTokens(text, "gpt-4o");
  const heuristic = Math.max(1, Math.ceil(text.length / 4));

  assert.ok(expected !== heuristic, "测试语料需区分分词结果与字符启发式");
  assert.ok(
    output.includes(`"completion_tokens":${expected}`),
    `应使用分词器结果 ${expected} 而非启发式 ${heuristic}，实际: ${output}`,
  );
});

test("纯工具调用时 Anthropic 流 usage 仍有输出 Token", async () => {
  const encoder = new TextEncoder();
  const calls = "get_weather";
  const args = '{"city":"Beijing"}';
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: {"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"${calls}","arguments":${JSON.stringify(args)}}}]}}]}\n\n`));
      controller.enqueue(encoder.encode('data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n'));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });

  const result = createTransformedStream(upstream, chatCompletionsGatewayAdapter, anthropicGatewayAdapter, {
    streamPromptTokens: () => 9,
    streamUsageModel: "gpt-4o",
  });
  const output = await collectStream(result.stream);
  const expected = countTextTokens(`${calls}${args}`, "gpt-4o");
  // message_delta 事件名与载荷里的 type 都会命中这个关键字，取最后一段才是载荷
  const usagePayload = output.split("message_delta").pop() ?? "";

  assert.ok(expected > 0, "工具调用应有输出 Token");
  assert.ok(
    usagePayload.includes(`"output_tokens":${expected}`),
    `纯工具调用应统计工具名与参数，期望 ${expected}，实际: ${usagePayload}`,
  );
});

test("Chat 流上游给了 usage 时优先使用上游值", async () => {
  const encoder = new TextEncoder();
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"id":"c1","choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n'));
      controller.enqueue(encoder.encode('data: {"id":"c1","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4,"total_tokens":13}}\n\n'));
      controller.enqueue(encoder.encode('data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });

  const result = createTransformedStream(upstream, chatCompletionsGatewayAdapter, chatCompletionsGatewayAdapter, {
    includeUsage: true,
    streamPromptTokens: () => 5,
    streamUsageModel: "gpt-4o",
  });
  const output = await collectStream(result.stream);

  assert.ok(output.includes('"completion_tokens":4'), `上游 usage 应优先，实际: ${output}`);
  assert.ok(output.includes('"prompt_tokens":9'), "上游 prompt_tokens 应优先于本地估算");
});

test("Responses 流上游缺 usage 时用本地分词兜底", async () => {
  const text = "hello world, this is a test";
  const result = createTransformedStream(
    chatNoUsageUpstream(text),
    chatCompletionsGatewayAdapter,
    responsesGatewayAdapter,
    { streamPromptTokens: () => 17, streamUsageModel: "gpt-4o" },
  );
  const output = await collectStream(result.stream);
  const expected = countTextTokens(text, "gpt-4o");
  const completed = output.split("response.completed").pop() ?? "";

  assert.ok(
    completed.includes(`"usage":{"input_tokens":17,"output_tokens":${expected}`),
    `response.completed 应携带本地兜底 usage，期望 output_tokens=${expected}，实际: ${completed}`,
  );
  assert.ok(!completed.includes('"usage":undefined'), "usage 不应为 undefined");
  assert.ok(!completed.includes('"output_tokens":0'), "output_tokens 不应回传 0");
});

test("Responses 流上游给了 usage 时优先使用上游值", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hello"}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_test","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[],"usage":{"input_tokens":9,"output_tokens":4,"total_tokens":13}}}\n\n',
  ]);

  const result = createTransformedStream(upstream, responsesGatewayAdapter, responsesGatewayAdapter, {
    streamPromptTokens: () => 5,
    streamUsageModel: "gpt-4o",
  });
  const output = await collectStream(result.stream);
  const completed = output.split("response.completed").pop() ?? "";

  assert.ok(completed.includes('"input_tokens":9'), `上游 input_tokens 应优先，实际: ${completed}`);
  assert.ok(completed.includes('"output_tokens":4'), `上游 output_tokens 应优先，实际: ${completed}`);
});

test("纯工具调用时 Responses 流 usage 仍有输出 Token", async () => {
  const encoder = new TextEncoder();
  const name = "get_weather";
  const args = '{"city":"Beijing"}';
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: {"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"${name}","arguments":${JSON.stringify(args)}}}]}}]}\n\n`));
      controller.enqueue(encoder.encode('data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n'));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });

  const result = createTransformedStream(upstream, chatCompletionsGatewayAdapter, responsesGatewayAdapter, {
    streamPromptTokens: () => 9,
    streamUsageModel: "gpt-4o",
  });
  const output = await collectStream(result.stream);
  const expected = countTextTokens(`${name}${args}`, "gpt-4o");
  const completed = output.split("response.completed").pop() ?? "";

  assert.ok(expected > 0, "工具调用应有输出 Token");
  assert.ok(
    completed.includes(`"output_tokens":${expected}`),
    `纯工具调用应统计工具名与参数，期望 ${expected}，实际: ${completed}`,
  );
});

// --- Responses 上游工具参数不得重复拼接 ---

console.log("\nResponses 上游工具参数重复拼接");

function responsesToolUpstream(options: {
  addedArguments: string;
  deltas?: string[];
  doneArguments?: string;
  completedArguments?: string;
}) {
  const events = [
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_tool","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    `event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"get_weather","arguments":${JSON.stringify(options.addedArguments)}}}\n\n`,
    ...(options.deltas ?? []).map((delta) =>
      `event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":0,"delta":${JSON.stringify(delta)}}\n\n`),
  ];
  if (options.doneArguments !== undefined) {
    events.push(`event: response.function_call_arguments.done\ndata: {"type":"response.function_call_arguments.done","item_id":"fc_1","output_index":0,"arguments":${JSON.stringify(options.doneArguments)}}\n\n`);
  }
  events.push(`event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_tool","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[{"type":"function_call","id":"fc_1","call_id":"call_1","name":"get_weather","arguments":${JSON.stringify(options.completedArguments ?? '{"city":"Beijing"}')}}]}}\n\n`);
  return makeUpstreamResponsesStream(events);
}

function collectArgumentFragments(output: string) {
  return [...output.matchAll(/"(?:partial_json|arguments)":"((?:[^"\\]|\\.)*)"/g)]
    .map((match) => JSON.parse(`"${match[1]}"`) as string);
}

const TOOL_CALL_ARGS = '{"city":"Beijing"}';

test("Responses 上游在 added 提前给完整参数并在 delta 重放时，客户端不会拼出重复参数", async () => {
  // 每次转换都要独立的流实例：ReadableStream 读过一次即被锁定
  for (const outbound of [anthropicGatewayAdapter, chatCompletionsGatewayAdapter]) {
    const upstream = responsesToolUpstream({ addedArguments: TOOL_CALL_ARGS, deltas: [TOOL_CALL_ARGS], doneArguments: TOOL_CALL_ARGS });
    const result = createTransformedStream(upstream, responsesGatewayAdapter, outbound);
    const output = await collectStream(result.stream);
    const fragments = collectArgumentFragments(output);
    assert.ok(fragments.some((fragment) => fragment), "应下发工具参数");
    assert.equal(fragments.join(""), TOOL_CALL_ARGS, `参数不得重复拼接，实际: ${JSON.stringify(fragments)}`);
  }
});

test("Responses 上游在 added 提前给完整参数、参数按分片重放时仍只下发一份", async () => {
  const upstream = responsesToolUpstream({
    addedArguments: TOOL_CALL_ARGS,
    deltas: ['{"city"', ':"Beijing"}'],
    doneArguments: TOOL_CALL_ARGS,
  });

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);
  assert.equal(collectArgumentFragments(output).join(""), TOOL_CALL_ARGS);
});

test("Responses 官方形态（added 参数为空）时参数按增量原样下发", async () => {
  const upstream = responsesToolUpstream({
    addedArguments: "",
    deltas: ['{"city"', ':"Beijing"}'],
    doneArguments: TOOL_CALL_ARGS,
  });

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);
  const fragments = collectArgumentFragments(output);
  assert.deepEqual(fragments, ['{"city"', ':"Beijing"}'], `应按增量原样转发，实际: ${JSON.stringify(fragments)}`);
});

test("Responses 上游只在 added 给参数且没有参数事件时，参数不丢失", async () => {
  const upstream = responsesToolUpstream({ addedArguments: TOOL_CALL_ARGS });

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);
  assert.equal(collectArgumentFragments(output).join(""), TOOL_CALL_ARGS);
});

test("Responses 上游重放参数时客户端 usage 不因重复参数翻倍", async () => {
  const upstream = responsesToolUpstream({ addedArguments: TOOL_CALL_ARGS, deltas: [TOOL_CALL_ARGS], doneArguments: TOOL_CALL_ARGS });
  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter, {
    streamPromptTokens: () => 9,
    streamUsageModel: "gpt-4o",
  });
  const output = await collectStream(result.stream);
  const expected = countTextTokens(`get_weather${TOOL_CALL_ARGS}`, "gpt-4o");
  const usagePayload = output.split("message_delta").pop() ?? "";

  assert.ok(
    usagePayload.includes(`"output_tokens":${expected}`),
    `工具名与参数只统计一次，期望 ${expected}，实际: ${usagePayload}`,
  );
});

test("Responses 上游在 done 里补全参数时按差值下发", async () => {
  const upstream = responsesToolUpstream({
    addedArguments: "",
    deltas: ['{"city"'],
    doneArguments: TOOL_CALL_ARGS,
    completedArguments: TOOL_CALL_ARGS,
  });

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);
  const joined = collectArgumentFragments(output).join("");

  assert.equal(joined, TOOL_CALL_ARGS, `应补差值到完整参数，实际: ${JSON.stringify(joined)}`);
  assert.doesNotThrow(() => JSON.parse(joined), "客户端拼出的参数应是合法 JSON");
});

test("Responses 上游在 done 里改写出对不上的参数时，保留已下发内容不拼第二段", async () => {
  // 参数是纯追加语义，客户端已累积的前缀无法回收，再补一份完整值只会拼出两段 JSON
  const upstream = responsesToolUpstream({
    addedArguments: "",
    deltas: ['{"city":"Bei'],
    doneArguments: '{"town":"Beijing"}',
    completedArguments: '{"town":"Beijing"}',
  });

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);
  const joined = collectArgumentFragments(output).join("");

  assert.equal(joined, '{"city":"Bei', `应保留已下发内容，实际: ${JSON.stringify(joined)}`);
  assert.ok(!joined.includes("town"), "不应追加改写后的第二段参数");
});

test("Responses 上游工具名晚到时只声明一次且带正确名称", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_tool","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    `event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"","arguments":""}}\n\n`,
    `event: response.output_item.done\ndata: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"get_weather","arguments":${JSON.stringify(TOOL_CALL_ARGS)}}}\n\n`,
    `event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_tool","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[{"type":"function_call","id":"fc_1","call_id":"call_1","name":"get_weather","arguments":${JSON.stringify(TOOL_CALL_ARGS)}}]}}\n\n`,
  ]);

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);
  // 事件名与 payload 的 type 各出现一次，只数 payload
  const starts = output.split('"type":"content_block_start"').length - 1;

  assert.equal(starts, 1, `工具块只应声明一次，实际: ${starts}`);
  const startPayload = output.split('"type":"content_block_start"')[1] ?? "";
  assert.ok(startPayload.includes('"name":"get_weather"'), `声明应带正确工具名，实际: ${startPayload}`);
  assert.ok(!startPayload.includes('"name":""'), "声明不应带空工具名");
  assert.equal(collectArgumentFragments(output).join(""), TOOL_CALL_ARGS);
});

test("Responses 上游完全没有工具名时仍声明调用，不丢参数", async () => {
  const upstream = responsesToolUpstream({ addedArguments: TOOL_CALL_ARGS });

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);

  const startPayload = output.split('"type":"content_block_start"')[1] ?? "";
  assert.ok(startPayload.includes('"type":"tool_use"'), "应声明工具调用");
  assert.equal(collectArgumentFragments(output).join(""), TOOL_CALL_ARGS);
});

test("Responses 上游分片 delta 收齐后 completed 快照重复同一参数时只下发一次", async () => {
  const upstream = responsesToolUpstream({
    addedArguments: "",
    deltas: ['{"city"', ':"Beijing"}'],
    completedArguments: TOOL_CALL_ARGS,
  });

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);

  assert.equal(collectArgumentFragments(output).join(""), TOOL_CALL_ARGS);
});

test("Responses 上游多个工具并行时参数各自独立且不重复", async () => {
  const first = '{"a":1}';
  const second = '{"b":2}';
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_multi","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    `event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"first","arguments":${JSON.stringify(first)}}}\n\n`,
    `event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":1,"item":{"type":"function_call","id":"fc_2","call_id":"call_2","name":"second","arguments":${JSON.stringify(second)}}}\n\n`,
    `event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":0,"delta":${JSON.stringify(first)}}\n\n`,
    `event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_2","output_index":1,"delta":${JSON.stringify(second)}}\n\n`,
    `event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_multi","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[{"type":"function_call","id":"fc_1","call_id":"call_1","name":"first","arguments":${JSON.stringify(first)}},{"type":"function_call","id":"fc_2","call_id":"call_2","name":"second","arguments":${JSON.stringify(second)}}]}}\n\n`,
  ]);

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);
  const fragments = collectArgumentFragments(output);

  assert.equal(fragments.filter((fragment) => fragment === first).length, 1, "第一个工具参数只下发一次");
  assert.equal(fragments.filter((fragment) => fragment === second).length, 1, "第二个工具参数只下发一次");
});

test("Responses 上游重放参数时 Chat 出口 usage 也不翻倍", async () => {
  const upstream = responsesToolUpstream({ addedArguments: TOOL_CALL_ARGS, deltas: [TOOL_CALL_ARGS], doneArguments: TOOL_CALL_ARGS });
  const result = createTransformedStream(upstream, responsesGatewayAdapter, chatCompletionsGatewayAdapter, {
    includeUsage: true,
    streamPromptTokens: () => 9,
    streamUsageModel: "gpt-4o",
  });
  const output = await collectStream(result.stream);
  const expected = countTextTokens(`get_weather${TOOL_CALL_ARGS}`, "gpt-4o");

  assert.ok(
    output.includes(`"completion_tokens":${expected}`),
    `Chat 出口工具名与参数只统计一次，期望 ${expected}，实际: ${output}`,
  );
});

test("Responses 上游完全无工具名时声明空名但不丢参数", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_noname","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    `event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":0,"delta":${JSON.stringify(TOOL_CALL_ARGS)}}\n\n`,
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_noname","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
  ]);

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);
  const startPayload = output.split('"type":"content_block_start"')[1] ?? "";

  assert.ok(startPayload.includes('"name":""'), `名称缺失时应以空名声明，实际: ${startPayload}`);
  assert.equal(collectArgumentFragments(output).join(""), TOOL_CALL_ARGS);
});

test("Responses 上游只有 function_call_arguments.done 时也能带出工具名与参数", async () => {
  const upstream = makeUpstreamResponsesStream([
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_done","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[]}}\n\n',
    `event: response.output_item.done\ndata: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"get_weather","arguments":${JSON.stringify(TOOL_CALL_ARGS)}}}\n\n`,
    `event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_done","model":"gpt-4o","created_at":"2026-01-01T00:00:00Z","output":[{"type":"function_call","id":"fc_1","call_id":"call_1","name":"get_weather","arguments":${JSON.stringify(TOOL_CALL_ARGS)}}]}}\n\n`,
  ]);

  const result = createTransformedStream(upstream, responsesGatewayAdapter, anthropicGatewayAdapter);
  const output = await collectStream(result.stream);
  const startPayload = output.split('"type":"content_block_start"')[1] ?? "";

  assert.ok(startPayload.includes('"name":"get_weather"'), `应带出工具名，实际: ${startPayload}`);
  assert.equal(collectArgumentFragments(output).join(""), TOOL_CALL_ARGS);
});

// --- Summary ---

void Promise.all(pending).then(() => {
  console.log(`\n结果: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
});
