import type { GatewayProtocol } from "@/lib/gateway/protocols";
import type { JsonRecord, NormalizedContentPart, NormalizedMessage } from "@/lib/gateway/normalized-message";
import { asRecord } from "@/lib/gateway/normalized-message";
import { redactUrlCredentials } from "@/lib/shared/redact";

export type IntermediateTool = {
  type: "function";
  name: string;
  description?: string;
  parameters?: unknown;
  strict?: boolean;
};

export type IntermediateToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; name: string };

export type IntermediateUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  text_tokens?: number;
  reasoning_tokens?: number;
  cache_read_tokens?: number;
  cache_creation_tokens?: number;
  cache_miss_tokens?: number;
};

export type IntermediateRequest = {
  sourceProtocol: GatewayProtocol;
  model: string;
  messages: NormalizedMessage[];
  stream: boolean;
  maxTokens?: unknown;
  temperature?: unknown;
  top_p?: unknown;
  stop?: unknown;
  stop_sequences?: unknown;
  tools?: IntermediateTool[];
  tool_choice?: IntermediateToolChoice;
  parallel_tool_calls?: unknown;
  stream_options?: unknown;
  user?: unknown;
  metadata?: unknown;
  response_format?: unknown;
  text?: unknown;
  thinking?: unknown;
  reasoning_effort?: unknown;
  context_management?: unknown;
  extra: JsonRecord;
};

export type IntermediateToolCall = {
  id?: string;
  name: string;
  arguments: string;
};

export type IntermediateResponse = {
  sourceProtocol: GatewayProtocol;
  id: string;
  model: string | null;
  created: number;
  role: "assistant";
  content: NormalizedContentPart[];
  tool_calls: IntermediateToolCall[];
  stop_reason: string | null;
  usage: IntermediateUsage | null;
  extra: JsonRecord;
};

export type ResponseAdapterOptions = {
  thinkingEnabled?: boolean;
  requestedModel?: string;
  includeUsage?: boolean;
  // 懒求值：仅在上游未返回 prompt_tokens、需要本地兜底时才真正分词
  streamPromptTokens?: () => number;
  // 本地分词兜底要按实际命中的上游模型选择编码族，别名（requestedModel）会落到错误的词表
  streamUsageModel?: string;
};

export type ProtocolBodyAdapter = {
  requestToIntermediate(body: JsonRecord, realModel: string): IntermediateRequest;
  requestFromIntermediate(request: IntermediateRequest): JsonRecord;
  responseToIntermediate(body: JsonRecord): IntermediateResponse;
  responseFromIntermediate(response: IntermediateResponse, options?: ResponseAdapterOptions): JsonRecord;
};

export function omitKeys(input: JsonRecord, keys: string[]) {
  const skip = new Set(keys);
  return Object.fromEntries(Object.entries(input).filter(([key]) => !skip.has(key)));
}

export function parseJsonObject(text: string) {
  return JSON.parse(text) as JsonRecord;
}

export function parseToolArguments(raw: string | undefined) {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return { raw: raw ?? "" };
  }
}

// 流式错误事件的载荷结构各协议不一（字符串、{message}、{code}），
// 统一提取可读信息，避免把上游限流、内容策略拒绝误报成流被截断
export function upstreamErrorText(value: unknown): string {
  const record = asRecord(value);
  if (record) {
    if (typeof record.message === "string" && record.message) return redactUrlCredentials(record.message);
    if (typeof record.code === "string" && record.code) return redactUrlCredentials(record.code);
  }
  if (typeof value === "string" && value) return redactUrlCredentials(value);
  return "未知错误";
}

export function finishReasonToAnthropic(value: string | null, hasTools: boolean) {
  // 截断优先于工具调用：stop_reason 只能取一个值，因长度上限被截断时
  // 即使已产生工具调用也应以 max_tokens 告知调用方
  if (value === "length") return "max_tokens";
  if (value === "tool_calls" || hasTools) return "tool_use";
  return "end_turn";
}

export function finishReasonFromAnthropic(value: string | null, hasTools: boolean) {
  if (value === "max_tokens") return "length";
  if (value === "tool_use" || hasTools) return "tool_calls";
  return "stop";
}

export function normalizeUsage(
  promptTokens: number,
  completionTokens: number,
  totalTokens?: number,
  details?: Pick<IntermediateUsage, "text_tokens" | "reasoning_tokens" | "cache_read_tokens" | "cache_creation_tokens" | "cache_miss_tokens">,
): IntermediateUsage {
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: Math.max(totalTokens ?? 0, promptTokens + completionTokens),
    ...(details?.text_tokens !== undefined ? { text_tokens: details.text_tokens } : {}),
    ...(details?.reasoning_tokens !== undefined ? { reasoning_tokens: details.reasoning_tokens } : {}),
    ...(details?.cache_read_tokens !== undefined ? { cache_read_tokens: details.cache_read_tokens } : {}),
    ...(details?.cache_creation_tokens !== undefined ? { cache_creation_tokens: details.cache_creation_tokens } : {}),
    ...(details?.cache_miss_tokens !== undefined ? { cache_miss_tokens: details.cache_miss_tokens } : {}),
  };
}
