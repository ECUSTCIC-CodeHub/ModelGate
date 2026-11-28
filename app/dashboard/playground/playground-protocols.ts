import { PLAYGROUND_ENDPOINT, PLAYGROUND_NUMERIC_LIMITS, PLAYGROUND_PARAM_SUPPORT, type PlaygroundConfig, type PlaygroundMessage, type PlaygroundProtocol } from "./playground-model";

// 操练场直接把请求交给网关，所以每种协议只负责两件事：
// 「按该协议拼请求体」和「按该协议读回复」。协议差异留在这里，不渗进对话界面。
export type PlaygroundRequest = {
  url: string;
  body: Record<string, unknown>;
};

export type PlaygroundUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
};

export type PlaygroundStreamEvent = {
  type: "delta" | "usage" | "done" | "error";
  text?: string;
  reasoning?: string;
  usage?: PlaygroundUsage | null;
  message?: string;
};

type ChatPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

// 采样参数是可选的：关掉开关的字段根本不进请求体。
// 只有「开了但值非法」才用边界值兜底，避免把一个明显越界的数字原样发给上游。
function optionalNumber(value: number | null, min: number, max: number): number | undefined {
  if (value === null || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, value));
}

function baseParams(config: PlaygroundConfig) {
  const params: Record<string, unknown> = {};
  const support = PLAYGROUND_PARAM_SUPPORT;
  const protocol = config.protocol;
  if (support.temperature[protocol]) {
    const temperature = optionalNumber(config.temperature, PLAYGROUND_NUMERIC_LIMITS.temperature.min, PLAYGROUND_NUMERIC_LIMITS.temperature.max);
    if (temperature !== undefined) params.temperature = temperature;
  }
  if (support.topP[protocol]) {
    const topP = optionalNumber(config.topP, PLAYGROUND_NUMERIC_LIMITS.topP.min, PLAYGROUND_NUMERIC_LIMITS.topP.max);
    if (topP !== undefined) params.top_p = topP;
  }
  if (support.frequencyPenalty[protocol]) {
    const frequencyPenalty = optionalNumber(config.frequencyPenalty, PLAYGROUND_NUMERIC_LIMITS.frequencyPenalty.min, PLAYGROUND_NUMERIC_LIMITS.frequencyPenalty.max);
    if (frequencyPenalty !== undefined) params.frequency_penalty = frequencyPenalty;
  }
  if (support.presencePenalty[protocol]) {
    const presencePenalty = optionalNumber(config.presencePenalty, PLAYGROUND_NUMERIC_LIMITS.presencePenalty.min, PLAYGROUND_NUMERIC_LIMITS.presencePenalty.max);
    if (presencePenalty !== undefined) params.presence_penalty = presencePenalty;
  }
  if (support.seed[protocol]) {
    const seed = config.seed.trim();
    if (seed !== "") {
      const value = Number(seed);
      if (Number.isInteger(value) && value >= PLAYGROUND_NUMERIC_LIMITS.seed.min && value <= PLAYGROUND_NUMERIC_LIMITS.seed.max) params.seed = value;
    }
  }
  return params;
}

// 历史消息一律转纯文本，图片只附加到「本轮」：
// 若每轮都重发旧图，配额会凭空翻倍，而且多数上游只接受最后一条消息带图。
function toChatMessages(messages: Pick<PlaygroundMessage, "role" | "content">[], config: PlaygroundConfig) {
  const rows: Array<{ role: string; content: string | ChatPart[] }> = [];
  const system = config.systemPrompt.trim();
  if (system) rows.push({ role: "system", content: system });
  for (const message of messages) {
    const content = message.content.trim();
    if (!content) continue;
    rows.push({ role: message.role, content });
  }
  return rows;
}

function toAnthropicParts(content: string, images: string[]) {
  const parts: Array<Record<string, unknown>> = [];
  if (content.trim()) parts.push({ type: "text", text: content });
  for (const image of images) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(image);
    if (match) {
      parts.push({ type: "image", source: { type: "base64", media_type: match[1].toLowerCase(), data: match[2] } });
    } else {
      parts.push({ type: "image", source: { type: "url", url: image } });
    }
  }
  return parts;
}

export function buildPlaygroundRequest(
  config: PlaygroundConfig,
  messages: Pick<PlaygroundMessage, "role" | "content">[],
  images: string[],
): PlaygroundRequest {
  const url = PLAYGROUND_ENDPOINT[config.protocol];
  const params = baseParams(config);
  // max_tokens 的字段名各协议不同，所以不进 baseParams，但仍以同一张支持表为准
  const maxTokens = PLAYGROUND_PARAM_SUPPORT.maxTokens[config.protocol]
    ? optionalNumber(config.maxTokens, PLAYGROUND_NUMERIC_LIMITS.maxTokens.min, PLAYGROUND_NUMERIC_LIMITS.maxTokens.max)
    : undefined;

  if (config.protocol === "chat_completions") {
    const history = toChatMessages(messages, config);
    if (images.length > 0) {
      const lastUser = history[history.length - 1];
      if (lastUser && lastUser.role === "user") {
        const parts: ChatPart[] = [{ type: "text", text: lastUser.content as string }];
        for (const image of images) parts.push({ type: "image_url", image_url: { url: image } });
        lastUser.content = parts;
      }
    }
    // 流式下 token 用量要显式索取：OpenAI 协议只在 stream_options.include_usage 时
    // 于最后一个 chunk 带上 usage，否则界面上「入/出」永远是空的。
    const body: Record<string, unknown> = {
      ...params,
      model: config.model,
      messages: history,
      stream: config.stream,
    };
    if (maxTokens !== undefined) body.max_tokens = maxTokens;
    if (config.stream) body.stream_options = { include_usage: true };
    return { url, body };
  }

  if (config.protocol === "responses") {
    const history = toChatMessages(messages, config);
    const input: Array<Record<string, unknown>> = [];
    let instructions = "";
    for (const row of history) {
      if (row.role === "system") {
        instructions = String(row.content);
        continue;
      }
      input.push({ type: "message", role: row.role, content: row.content });
    }
    if (images.length > 0) {
      const lastItem = input[input.length - 1];
      if (lastItem && lastItem.role === "user") {
        const parts: Array<Record<string, unknown>> = [{ type: "input_text", text: String(lastItem.content) }];
        for (const image of images) parts.push({ type: "input_image", image_url: image });
        lastItem.content = parts;
      }
    }
    // baseParams 已按协议过滤掉该协议不生效的字段，这里不再单独判断
    const body: Record<string, unknown> = {
      ...params,
      model: config.model,
      input,
      stream: config.stream,
    };
    if (maxTokens !== undefined) body.max_output_tokens = maxTokens;
    if (instructions) body.instructions = instructions;
    if (config.stream) body.stream_options = { include_usage: true };
    return { url, body };
  }

  const lastIndex = messages.length - 1;
  const history: Array<Record<string, unknown>> = [];
  for (let index = 0; index <= lastIndex; index++) {
    const message = messages[index];
    if (!message.content.trim()) continue;
    history.push({
      role: message.role,
      content: index === lastIndex && message.role === "user" && images.length > 0
        ? toAnthropicParts(message.content, images)
        : message.content,
    });
  }
  const body: Record<string, unknown> = {
    ...params,
    model: config.model,
    messages: history,
    stream: config.stream,
  };
  if (config.systemPrompt.trim()) body.system = config.systemPrompt.trim();
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  return { url, body };
}

function readNumber(value: unknown): number | null {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

function contentToString(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  let text = "";
  for (const part of value) {
    if (!part || typeof part !== "object") continue;
    const record = part as Record<string, unknown>;
    if ((record.type === "text" || record.type === "output_text") && typeof record.text === "string") {
      text += record.text;
    }
  }
  return text;
}

function decodeChatCompletions(payload: Record<string, unknown>): PlaygroundStreamEvent[] {
  const events: PlaygroundStreamEvent[] = [];
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  for (const raw of choices) {
    if (!raw || typeof raw !== "object") continue;
    const choice = raw as Record<string, unknown>;
    const delta = (choice.delta ?? choice.message ?? null) as Record<string, unknown> | null;
    if (delta) {
      const content = contentToString(delta.content);
      if (content) events.push({ type: "delta", text: content });
      const reasoning = typeof delta.reasoning_content === "string"
        ? delta.reasoning_content
        : typeof delta.reasoning === "string" ? delta.reasoning : "";
      if (reasoning) events.push({ type: "delta", reasoning });
    }
    // 有 finish_reason 就说明这一轮已经完整结束；部分上游不发 [DONE]，
    // 只靠 [DONE] 判定会把正常结束的回复误标成「响应中断」。
    const finishReason = typeof choice.finish_reason === "string" ? choice.finish_reason : null;
    if (finishReason === "content_filter") {
      events.push({ type: "error", message: "输出被上游内容过滤策略截断。" });
    } else if (finishReason !== null) {
      events.push({ type: "done" });
    }
  }
  const usage = payload.usage && typeof payload.usage === "object" ? payload.usage as Record<string, unknown> : null;
  if (usage) {
    events.push({
      type: "usage",
      usage: { inputTokens: readNumber(usage.prompt_tokens), outputTokens: readNumber(usage.completion_tokens) },
    });
  }
  return events;
}

function decodeResponses(payload: Record<string, unknown>): PlaygroundStreamEvent[] {
  const events: PlaygroundStreamEvent[] = [];
  const type = typeof payload.type === "string" ? payload.type : "";
  if (type === "response.output_text.delta") {
    if (typeof payload.delta === "string") events.push({ type: "delta", text: payload.delta });
  } else if (type === "response.refusal.delta") {
    // 拒答单独走错误分支：混进正文会让用户以为模型真的回答了
    const refusal = typeof payload.delta === "string" ? payload.delta : "";
    events.push({ type: "error", message: refusal ? `上游拒绝回答：${refusal}` : "上游拒绝回答。" });
  } else if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
    if (typeof payload.delta === "string") events.push({ type: "delta", reasoning: payload.delta });
  } else if (type === "response.completed" || type === "response.incomplete") {
    const response = payload.response && typeof payload.response === "object" ? payload.response as Record<string, unknown> : null;
    const usage = response?.usage && typeof response.usage === "object" ? response.usage as Record<string, unknown> : null;
    if (usage) {
      events.push({
        type: "usage",
        usage: { inputTokens: readNumber(usage.input_tokens), outputTokens: readNumber(usage.output_tokens) },
      });
    }
    if (type === "response.incomplete") {
      // 截断原因要说出来：是「最大输出」设小了还是被内容过滤了，用户没法自己猜
      const details = response?.incomplete_details && typeof response.incomplete_details === "object"
        ? (response.incomplete_details as Record<string, unknown>)
        : null;
      const reason = typeof details?.reason === "string" ? details.reason : "";
      const message = reason === "max_output_tokens"
        ? "已达到最大输出上限，回复被截断。"
        : reason === "content_filter"
          ? "回复被上游内容过滤截断。"
          : "回复未完整生成就被上游结束。";
      events.push({ type: "error", message });
      return events;
    }
    events.push({ type: "done" });
  } else if (type === "response.failed") {
    const response = payload.response && typeof payload.response === "object" ? payload.response as Record<string, unknown> : null;
    const error = response?.error && typeof response.error === "object" ? (response.error as Record<string, unknown>) : null;
    events.push({ type: "error", message: typeof error?.message === "string" ? error.message : "上游返回 response.failed。" });
  }
  return events;
}

function decodeAnthropic(payload: Record<string, unknown>): PlaygroundStreamEvent[] {
  const events: PlaygroundStreamEvent[] = [];
  const type = typeof payload.type === "string" ? payload.type : "";
  if (type === "content_block_delta") {
    const delta = payload.delta && typeof payload.delta === "object" ? payload.delta as Record<string, unknown> : null;
    if (delta) {
      if (typeof delta.text === "string") events.push({ type: "delta", text: delta.text });
      if (typeof delta.thinking === "string") events.push({ type: "delta", reasoning: delta.thinking });
    }
  } else if (type === "message_delta") {
    const usage = payload.usage && typeof payload.usage === "object" ? payload.usage as Record<string, unknown> : null;
    if (usage) {
      events.push({
        type: "usage",
        usage: { inputTokens: readNumber(usage.input_tokens), outputTokens: readNumber(usage.output_tokens) },
      });
    }
  } else if (type === "message_stop") {
    events.push({ type: "done" });
  } else if (type === "error") {
    const error = payload.error && typeof payload.error === "object" ? payload.error as Record<string, unknown> : null;
    events.push({ type: "error", message: typeof error?.message === "string" ? error.message : "上游返回错误事件。" });
  }
  return events;
}

export function decodePlaygroundPayload(protocol: PlaygroundProtocol, payload: Record<string, unknown>): PlaygroundStreamEvent[] {
  if (protocol === "responses") return decodeResponses(payload);
  if (protocol === "anthropic_messages") return decodeAnthropic(payload);
  return decodeChatCompletions(payload);
}

// 非流式回复：正文与用量一次性从整体响应里取
export function readNonStreamResponse(protocol: PlaygroundProtocol, payload: Record<string, unknown>): {
  text: string;
  reasoning: string;
  usage: PlaygroundUsage | null;
} {
  if (protocol === "responses") {
    const output = Array.isArray(payload.output) ? payload.output : [];
    let text = "";
    let reasoning = "";
    for (const item of output) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (record.type === "message") text += contentToString(record.content);
      if (record.type === "reasoning") {
        reasoning += contentToString(record.content) + contentToString(record.summary);
      }
    }
    const usage = payload.usage && typeof payload.usage === "object" ? payload.usage as Record<string, unknown> : null;
    return {
      text,
      reasoning,
      usage: usage ? { inputTokens: readNumber(usage.input_tokens), outputTokens: readNumber(usage.output_tokens) } : null,
    };
  }

  if (protocol === "anthropic_messages") {
    const blocks = Array.isArray(payload.content) ? payload.content : [];
    let text = "";
    let reasoning = "";
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      const record = block as Record<string, unknown>;
      if (record.type === "text" && typeof record.text === "string") text += record.text;
      if (record.type === "thinking" && typeof record.thinking === "string") reasoning += record.thinking;
    }
    const usage = payload.usage && typeof payload.usage === "object" ? payload.usage as Record<string, unknown> : null;
    return {
      text,
      reasoning,
      usage: usage ? { inputTokens: readNumber(usage.input_tokens), outputTokens: readNumber(usage.output_tokens) } : null,
    };
  }

  const choice = Array.isArray(payload.choices) && payload.choices[0] ? payload.choices[0] as Record<string, unknown> : null;
  const message = choice?.message && typeof choice.message === "object" ? choice.message as Record<string, unknown> : null;
  const usage = payload.usage && typeof payload.usage === "object" ? payload.usage as Record<string, unknown> : null;
  return {
    text: contentToString(message?.content),
    reasoning: typeof message?.reasoning_content === "string" ? message.reasoning_content : "",
    usage: usage ? { inputTokens: readNumber(usage.prompt_tokens), outputTokens: readNumber(usage.completion_tokens) } : null,
  };
}
