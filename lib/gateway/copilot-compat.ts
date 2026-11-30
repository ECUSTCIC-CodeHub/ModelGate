import { asArray, asRecord, type JsonRecord } from "@/lib/gateway/normalized-message";
import type { StreamTransformResult } from "@/lib/gateway/protocol-adapters/streaming";
import { createSseFrameReader, isDoneSentinel, parseSseFrame, type SseFrame } from "@/lib/shared/sse-frames";

type ToolNamePolicy = {
  allowedNames: Set<string>;
  fallbackName: string | null;
};

type StreamToolState = {
  id: string;
  name: string;
  valid: boolean;
};

type StreamChoiceState = {
  toolCalls: Map<number, StreamToolState>;
  emittedToolCall: boolean;
  emittedContent: boolean;
  droppedToolText: boolean;
  pendingToolText: string;
};

const TOOL_FINISH_REASONS = new Set(["tool_calls", "function_call"]);
const TOOL_CALL_START = "<tool_call";

const REASONING_EFFORT_BUDGETS: Record<string, number> = {
  minimal: 256,
  low: 512,
  medium: 1024,
  high: 2048,
};
const DEFAULT_THINKING = { enableThinking: true, thinkingTokenBudget: 1024 };

function getOpenAiReasoningEffort(body: Record<string, unknown>) {
  if (typeof body.reasoning_effort === "string") return body.reasoning_effort;
  const reasoning = asRecord(body.reasoning);
  if (typeof reasoning?.effort === "string") return reasoning.effort;
  return null;
}

function openAiReasoningToThinking(body: Record<string, unknown>) {
  const effort = getOpenAiReasoningEffort(body)?.toLowerCase();
  if (!effort) return null;

  if (effort === "none" || effort === "off" || effort === "disabled") {
    return { enableThinking: false, thinkingTokenBudget: 0 };
  }

  const budget = REASONING_EFFORT_BUDGETS[effort];
  return budget === undefined ? null : { enableThinking: true, thinkingTokenBudget: budget };
}

export function normalizeCopilotChatCompletionRequest(body: Record<string, unknown>) {
  const thinking = openAiReasoningToThinking(body) ?? DEFAULT_THINKING;

  const chatTemplateKwargs = asRecord(body.chat_template_kwargs);
  const next: Record<string, unknown> = { ...body };
  if (typeof chatTemplateKwargs?.enable_thinking !== "boolean") {
    next.chat_template_kwargs = {
      ...(chatTemplateKwargs ?? {}),
      enable_thinking: thinking.enableThinking,
    };
  }
  if (next.thinking_token_budget === undefined) {
    next.thinking_token_budget = thinking.thinkingTokenBudget;
  }
  return next;
}

function preserveReasoningDelta(delta: JsonRecord) {
  return { ...delta };
}

function decodeXmlEntities(value: string) {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function normalizePseudoToolArgumentValue(value: string) {
  const decoded = decodeXmlEntities(value).trim();
  const markdownLink = decoded.match(/^\[([^\]]+)\]\([^)]+\)$/);
  return markdownLink?.[1] ?? decoded;
}

// 原正则 /<parameter...>([\s\S]*?)<\/parameter>/g 在「大量 <parameter= 但无 </parameter>」的
// 畸形输入上会灾难性回溯（O(n^2)）。注意：即便把值捕获改成 indexOf，只要开标签仍用带 g 的
// exec，在 <parameter= 洪泛且无闭合时每轮 exec 都要重扫后缀，累计仍是 O(n^2)（实测 160KB 约 8s）。
// 因此开标签定位也改纯 indexOf + 手写属性解析，游标单调前进、绝不回退，整体严格线性。
const PARAMETER_OPEN_TAG = "<parameter";

// 解析 <parameter\s*=\s*["']?NAME["']?\s*>。成功返回 { key, tagEnd }；失败返回 { scanEnd }，
// scanEnd 为扫描停止位置，供调用方把游标推进到该处，保证整体严格线性（不会对同一后缀反复重扫）。
// NAME 扫描在遇到 < 时也停止（合法 NAME 不含 <），避免「<parameter= 无 > 洪泛」时一路扫到串尾。
function parseParameterOpenTag(raw: string, openIndex: number): { key: string; tagEnd: number } | { scanEnd: number } {
  let i = openIndex + PARAMETER_OPEN_TAG.length;
  const len = raw.length;
  // \s*
  while (i < len && /\s/.test(raw[i])) i += 1;
  if (raw[i] !== "=") return { scanEnd: i };
  i += 1;
  // \s*
  while (i < len && /\s/.test(raw[i])) i += 1;
  // 可选引号
  const quote = raw[i] === '"' || raw[i] === "'" ? raw[i] : "";
  if (quote) i += 1;
  // NAME: [^>\s"']+（与原正则一致，不含 < 停止，靠失败时 cursor=scanEnd 保证线性）
  const nameStart = i;
  while (i < len && raw[i] !== ">" && !/\s/.test(raw[i]) && raw[i] !== '"' && raw[i] !== "'") i += 1;
  const key = raw.slice(nameStart, i).trim();
  // 可选闭合引号
  if (quote && raw[i] === quote) i += 1;
  // \s*
  while (i < len && /\s/.test(raw[i])) i += 1;
  if (raw[i] !== ">") return { scanEnd: i };
  return { key, tagEnd: i + 1 };
}

function parsePseudoToolArguments(raw: string) {
  const args: Record<string, string> = {};
  let cursor = 0;
  while (true) {
    const openIndex = raw.indexOf(PARAMETER_OPEN_TAG, cursor);
    if (openIndex === -1) break;
    const tag = parseParameterOpenTag(raw, openIndex);
    if (!("tagEnd" in tag)) {
      // 不是合法开标签：游标推进到扫描停止处（至少越过 <parameter），保证单调前进、整体线性
      cursor = Math.max(tag.scanEnd, openIndex + PARAMETER_OPEN_TAG.length);
      continue;
    }
    // 闭合标签必须是 </parameter\s*>（与原正则一致），否则不是有效对
    const close = findParameterCloseTag(raw, tag.tagEnd);
    if (!close) break;
    if (tag.key) args[tag.key] = normalizePseudoToolArgumentValue(raw.slice(tag.tagEnd, close.tagStart));
    cursor = close.tagEnd;
  }
  return JSON.stringify(args);
}

const PARAMETER_CLOSE_TAG = "</parameter";

// 从 fromIndex 起找合法的 </parameter\s*>；返回 { tagStart, tagEnd } 或 null。游标只前进。
function findParameterCloseTag(raw: string, fromIndex: number): { tagStart: number; tagEnd: number } | null {
  let search = fromIndex;
  while (true) {
    const tagStart = raw.indexOf(PARAMETER_CLOSE_TAG, search);
    if (tagStart === -1) return null;
    let i = tagStart + PARAMETER_CLOSE_TAG.length;
    while (i < raw.length && /\s/.test(raw[i])) i += 1;
    if (raw[i] === ">") return { tagStart, tagEnd: i + 1 };
    // 该 </parameter 后不是空白+>，不是合法闭合，从其后继续找
    search = tagStart + PARAMETER_CLOSE_TAG.length;
  }
}

// 原正则 /<tool_call...><function=NAME>([\s\S]*?)(?:<\/function...|<\/tool_call>)/ 在
// 「大量 <tool_call 但无 >」或「大量 <tool_call> 但无闭合」的畸形输入上灾难性回溯（O(n^2)，
// 实测 <tool_call 无 > 洪泛 160KB 约 5.4s）。注意：只要开标签仍用带 g 的 exec，即便值捕获
// 改成 indexOf，每轮 exec 仍会重扫后缀。因此开标签定位全部改纯 indexOf + 手写解析，游标单调前进。
const TOOL_CALL_OPEN = "<tool_call";
const FUNCTION_OPEN = "<function";
const FUNCTION_CLOSE = "</function";
const TOOL_CALL_CLOSE = "</tool_call";

// 从 pos 起跳过空白，返回第一个非空白位置。
function skipWhitespace(raw: string, pos: number): number {
  let i = pos;
  while (i < raw.length && /\s/.test(raw[i])) i += 1;
  return i;
}

// 解析 <function\s*=\s*["']?NAME["']?\s*>，返回 { name, tagEnd } 或 null。游标只前进。
function parseFunctionOpenTag(raw: string, openIndex: number): { name: string; tagEnd: number } | null {
  let i = skipWhitespace(raw, openIndex + FUNCTION_OPEN.length);
  if (raw[i] !== "=") return null;
  i = skipWhitespace(raw, i + 1);
  const quote = raw[i] === '"' || raw[i] === "'" ? raw[i] : "";
  if (quote) i += 1;
  const nameStart = i;
  while (i < raw.length && raw[i] !== ">" && !/\s/.test(raw[i]) && raw[i] !== '"' && raw[i] !== "'") i += 1;
  const name = raw.slice(nameStart, i).trim();
  // 名字必须非空（与原正则 [^>\s"']+ 一致），空名视为非法开标签
  if (!name) return null;
  if (quote && raw[i] === quote) i += 1;
  i = skipWhitespace(raw, i);
  if (raw[i] !== ">") return null;
  return { name, tagEnd: i + 1 };
}

function parsePseudoToolCall(raw: string, index: number, policy: ToolNamePolicy): JsonRecord | null {
  const openIndex = raw.indexOf(TOOL_CALL_OPEN);
  if (openIndex === -1) return null;
  // 词边界：<tool_call 之后不能再跟单词字符（否则 <tool_calls> 等不应匹配，与原正则 \b 一致）
  const afterTag = openIndex + TOOL_CALL_OPEN.length;
  if (afterTag < raw.length && /[A-Za-z0-9_]/.test(raw[afterTag])) return null;
  // <tool_call 之后必须有一个 > 结束开标签；没有则整体失败（不回退重试，保持线性）
  const toolGt = raw.indexOf(">", afterTag);
  if (toolGt === -1) return null;
  // 其后（仅跳过空白）必须紧跟 <function=NAME>，与原正则 <tool_call...>\s*<function...> 严格一致
  const fnOpenIndex = skipWhitespace(raw, toolGt + 1);
  if (!raw.startsWith(FUNCTION_OPEN, fnOpenIndex)) return null;
  const fnTag = parseFunctionOpenTag(raw, fnOpenIndex);
  if (!fnTag) return null;
  const name = normalizeToolName(fnTag.name, "", policy);
  if (!name) return null;

  const valueStart = fnTag.tagEnd;
  const fnCloseIndex = raw.indexOf(FUNCTION_CLOSE, valueStart);
  const toolCloseIndex = raw.indexOf(TOOL_CALL_CLOSE, valueStart);
  // 取两种闭合中更早出现的那个，语义与原正则的非贪婪分支一致
  let valueEnd: number;
  if (fnCloseIndex !== -1 && (toolCloseIndex === -1 || fnCloseIndex < toolCloseIndex)) {
    valueEnd = fnCloseIndex;
  } else if (toolCloseIndex !== -1) {
    valueEnd = toolCloseIndex;
  } else {
    return null;
  }

  return {
    index,
    id: buildToolCallId(null),
    type: "function",
    function: {
      name,
      arguments: parsePseudoToolArguments(raw.slice(valueStart, valueEnd)),
    },
  };
}

function trailingToolCallStartPrefixLength(value: string) {
  const maxLength = Math.min(value.length, TOOL_CALL_START.length - 1);
  for (let length = maxLength; length > 0; length -= 1) {
    if (TOOL_CALL_START.startsWith(value.slice(-length))) return length;
  }
  return 0;
}

function findPseudoToolCallEnd(value: string, fromIndex: number) {
  const pattern = /<\/tool_call\s*>/g;
  pattern.lastIndex = fromIndex;
  const match = pattern.exec(value);
  return match ? match.index + match[0].length : -1;
}

function normalizePseudoToolTextContent(
  content: unknown,
  policy: ToolNamePolicy,
): { content: unknown; toolCalls: JsonRecord[]; droppedToolText: boolean } {
  if (typeof content !== "string" || !content.includes(TOOL_CALL_START)) {
    return { content, toolCalls: [], droppedToolText: false };
  }

  const toolCalls: JsonRecord[] = [];
  const visibleParts: string[] = [];
  let droppedToolText = false;
  let cursor = 0;

  while (cursor < content.length) {
    const start = content.indexOf(TOOL_CALL_START, cursor);
    if (start === -1) {
      visibleParts.push(content.slice(cursor));
      break;
    }

    visibleParts.push(content.slice(cursor, start));
    const end = findPseudoToolCallEnd(content, start);
    if (end === -1) {
      visibleParts.push(content.slice(start));
      break;
    }

    const rawToolCall = content.slice(start, end);
    const toolCall = parsePseudoToolCall(rawToolCall, toolCalls.length, policy);
    if (toolCall) {
      toolCalls.push(toolCall);
    } else {
      droppedToolText = true;
    }
    cursor = end;
  }

  const visibleContent = visibleParts.join("").trim();
  return {
    content: visibleContent || (droppedToolText ? "模型返回了无法解析的工具调用，请重试。" : ""),
    toolCalls,
    droppedToolText,
  };
}

function normalizePseudoResponseToolCalls(toolCalls: JsonRecord[]) {
  return toolCalls.map((toolCall) => {
    const nextToolCall = { ...toolCall };
    delete nextToolCall.index;
    return nextToolCall;
  });
}

function createToolNamePolicy(requestBody: Record<string, unknown>): ToolNamePolicy {
  const names: string[] = [];
  for (const tool of asArray(requestBody.tools)) {
    const record = asRecord(tool);
    const fn = asRecord(record?.function);
    if (record?.type === "function" && typeof fn?.name === "string" && fn.name) {
      names.push(fn.name);
    }
  }

  for (const fn of asArray(requestBody.functions)) {
    const record = asRecord(fn);
    if (typeof record?.name === "string" && record.name) {
      names.push(record.name);
    }
  }

  const allowedNames = new Set(names);
  return {
    allowedNames,
    fallbackName: allowedNames.size === 1 ? [...allowedNames][0] : null,
  };
}

function normalizeToolName(name: unknown, existing: string, policy: ToolNamePolicy) {
  if (typeof name === "string" && name) {
    if (policy.allowedNames.size === 0) return name;
    return policy.allowedNames.has(name) ? name : null;
  }
  if (existing) return existing;
  return policy.fallbackName;
}

function buildToolCallId(value: unknown, existing?: string) {
  if (typeof value === "string" && value) return value;
  if (existing) return existing;
  return `call_${crypto.randomUUID().replace(/-/g, "")}`;
}

function normalizeResponseToolCall(
  raw: unknown,
  policy: ToolNamePolicy,
): JsonRecord | null {
  const record = asRecord(raw);
  const fn = asRecord(record?.function);
  if (!record || !fn) return null;

  const name = normalizeToolName(fn.name, "", policy);
  if (!name) return null;

  return {
    id: buildToolCallId(record.id),
    type: "function",
    function: {
      name,
      arguments: typeof fn.arguments === "string" ? fn.arguments : "",
    },
  };
}

function normalizePseudoStreamToolText(
  content: string,
  state: StreamChoiceState,
  policy: ToolNamePolicy,
) {
  const toolCalls: JsonRecord[] = [];
  let visibleContent = "";
  let incoming = content;

  if (state.pendingToolText) {
    incoming = state.pendingToolText + incoming;
    state.pendingToolText = "";
  }

  while (incoming) {
    const start = incoming.indexOf(TOOL_CALL_START);
    if (start === -1) {
      const pendingPrefixLength = trailingToolCallStartPrefixLength(incoming);
      if (pendingPrefixLength > 0) {
        visibleContent += incoming.slice(0, -pendingPrefixLength);
        state.pendingToolText = incoming.slice(-pendingPrefixLength);
      } else {
        visibleContent += incoming;
      }
      break;
    }

    visibleContent += incoming.slice(0, start);
    const end = findPseudoToolCallEnd(incoming, start);
    if (end === -1) {
      state.pendingToolText = incoming.slice(start);
      break;
    }

    const rawToolCall = incoming.slice(start, end);
    const toolCall = parsePseudoToolCall(rawToolCall, state.toolCalls.size + toolCalls.length, policy);
    if (toolCall) {
      state.emittedToolCall = true;
      toolCalls.push(toolCall);
    } else {
      state.droppedToolText = true;
    }
    incoming = incoming.slice(end);
  }

  return { visibleContent, toolCalls };
}

function legacyFunctionCallToToolCall(functionCall: JsonRecord) {
  return {
    id: `call_${crypto.randomUUID().replace(/-/g, "")}`,
    type: "function",
    function: {
      name: functionCall.name,
      arguments: typeof functionCall.arguments === "string" ? functionCall.arguments : "",
    },
  };
}

export function normalizeCopilotChatCompletionText(text: string, requestBody: Record<string, unknown>) {
  let parsed: JsonRecord;
  try {
    parsed = JSON.parse(text) as JsonRecord;
  } catch {
    return text;
  }

  const policy = createToolNamePolicy(requestBody);
  const choices = asArray(parsed.choices);
  if (choices.length === 0) return text;

  const normalizedChoices = choices.map((choice) => {
    const choiceRecord = asRecord(choice);
    const message = asRecord(choiceRecord?.message);
    if (!choiceRecord || !message) return choice;

    const rawToolCalls = [...asArray(message.tool_calls)];
    const legacyFunctionCall = asRecord(message.function_call);
    if (legacyFunctionCall) rawToolCalls.push(legacyFunctionCallToToolCall(legacyFunctionCall));

    const normalizedPseudoToolText = normalizePseudoToolTextContent(message.content, policy);
    const toolCalls = [
      ...rawToolCalls
      .map((toolCall) => normalizeResponseToolCall(toolCall, policy))
      .filter((toolCall): toolCall is JsonRecord => Boolean(toolCall)),
      ...normalizePseudoResponseToolCalls(normalizedPseudoToolText.toolCalls),
    ];
    const nextMessage: JsonRecord = preserveReasoningDelta(message);
    nextMessage.content = normalizedPseudoToolText.content;
    delete nextMessage.function_call;

    if (toolCalls.length > 0) {
      nextMessage.tool_calls = toolCalls;
    } else {
      delete nextMessage.tool_calls;
    }

    const finishReason = typeof choiceRecord.finish_reason === "string" ? choiceRecord.finish_reason : null;
    return {
      ...choiceRecord,
      message: nextMessage,
      finish_reason: TOOL_FINISH_REASONS.has(finishReason ?? "") || normalizedPseudoToolText.toolCalls.length > 0
        ? toolCalls.length > 0 ? "tool_calls" : "stop"
        : choiceRecord.finish_reason,
    };
  });

  return JSON.stringify({
    ...parsed,
    choices: normalizedChoices,
  });
}

function choiceState(states: Map<number, StreamChoiceState>, choiceIndex: number) {
  const existing = states.get(choiceIndex);
  if (existing) return existing;
  const next = {
    toolCalls: new Map<number, StreamToolState>(),
    emittedToolCall: false,
    emittedContent: false,
    droppedToolText: false,
    pendingToolText: "",
  };
  states.set(choiceIndex, next);
  return next;
}

function normalizeStreamToolCall(
  raw: unknown,
  fallbackIndex: number,
  state: StreamChoiceState,
  policy: ToolNamePolicy,
): JsonRecord | null {
  const record = asRecord(raw);
  if (!record) return null;

  const fn = asRecord(record.function);
  const index = Number.isFinite(Number(record.index)) ? Number(record.index) : fallbackIndex;
  const existing = state.toolCalls.get(index);
  const incomingName = typeof fn?.name === "string" && fn.name ? fn.name : "";
  if (existing && !existing.valid && !incomingName) return null;

  const name = normalizeToolName(fn?.name, existing?.name ?? "", policy);
  if (!name) {
    state.toolCalls.set(index, {
      id: existing?.id ?? buildToolCallId(record.id),
      name: existing?.name ?? "",
      valid: false,
    });
    return null;
  }

  const id = buildToolCallId(record.id, existing?.id);
  const nextState = {
    id,
    name,
    valid: true,
  };
  state.toolCalls.set(index, nextState);
  state.emittedToolCall = true;

  return {
    index,
    id,
    type: "function",
    function: {
      name,
      arguments: typeof fn?.arguments === "string" ? fn.arguments : "",
    },
  };
}

function normalizeStreamDelta(delta: JsonRecord, state: StreamChoiceState, policy: ToolNamePolicy) {
  const nextDelta: JsonRecord = preserveReasoningDelta(delta);
  const rawToolCalls = [...asArray(delta.tool_calls)];
  const content = typeof nextDelta.content === "string" ? nextDelta.content : "";
  const pseudoToolText = content ? normalizePseudoStreamToolText(content, state, policy) : { visibleContent: "", toolCalls: [] };
  if (content) {
    if (pseudoToolText.visibleContent) {
      nextDelta.content = pseudoToolText.visibleContent;
      state.emittedContent = true;
    } else {
      delete nextDelta.content;
    }
    rawToolCalls.push(...pseudoToolText.toolCalls);
  }

  const functionCall = asRecord(delta.function_call);
  if (functionCall) {
    rawToolCalls.push({
      index: 0,
      function: {
        name: functionCall.name,
        arguments: typeof functionCall.arguments === "string" ? functionCall.arguments : "",
      },
    });
  }

  delete nextDelta.function_call;

  if (rawToolCalls.length === 0) return nextDelta;

  const toolCalls = rawToolCalls
    .map((toolCall, index) => normalizeStreamToolCall(toolCall, index, state, policy))
    .filter((toolCall): toolCall is JsonRecord => Boolean(toolCall));

  if (toolCalls.length > 0) {
    nextDelta.tool_calls = toolCalls;
  } else {
    delete nextDelta.tool_calls;
  }

  return nextDelta;
}

function normalizeCopilotChatChunk(
  chunk: JsonRecord,
  states: Map<number, StreamChoiceState>,
  policy: ToolNamePolicy,
) {
  const choices = asArray(chunk.choices);
  if (choices.length === 0) return chunk;

  const normalizedChoices = choices.map((choice) => {
    const choiceRecord = asRecord(choice);
    if (!choiceRecord) return choice;

    const index = Number.isFinite(Number(choiceRecord.index)) ? Number(choiceRecord.index) : 0;
    const state = choiceState(states, index);
    const delta = asRecord(choiceRecord.delta);
    const nextDelta = delta ? normalizeStreamDelta(delta, state, policy) : choiceRecord.delta;
    const finishReason = typeof choiceRecord.finish_reason === "string" ? choiceRecord.finish_reason : null;
    if (finishReason && state.droppedToolText && !state.emittedToolCall && !state.emittedContent) {
      state.emittedContent = true;
      return {
        ...choiceRecord,
        delta: { content: "模型返回了无法解析的工具调用，请重试。" },
        finish_reason: "stop",
      };
    }

    return {
      ...choiceRecord,
      delta: nextDelta,
      finish_reason: finishReason && (state.emittedToolCall || TOOL_FINISH_REASONS.has(finishReason))
        ? state.emittedToolCall ? "tool_calls" : "stop"
        : choiceRecord.finish_reason,
    };
  });

  return {
    ...chunk,
    choices: normalizedChoices,
  };
}

function normalizeSseEvent(
  frame: SseFrame,
  states: Map<number, StreamChoiceState>,
  policy: ToolNamePolicy,
) {
  if (!frame.hasData) return `${frame.raw}\n\n`;

  const data = frame.data;
  if (isDoneSentinel(data)) return "data: [DONE]\n\n";

  try {
    const parsed = JSON.parse(data) as JsonRecord;
    return `data: ${JSON.stringify(normalizeCopilotChatChunk(parsed, states, policy))}\n\n`;
  } catch {
    return `${frame.raw}\n\n`;
  }
}

export function applyCopilotCompatibilityToChatStream(
  result: StreamTransformResult,
  requestBody: Record<string, unknown>,
): StreamTransformResult {
  const reader = result.stream.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const states = new Map<number, StreamChoiceState>();
  const policy = createToolNamePolicy(requestBody);
  const frameReader = createSseFrameReader();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;

          for (const frame of frameReader.push(decoder.decode(value, { stream: true }))) {
            controller.enqueue(encoder.encode(normalizeSseEvent(frame, states, policy)));
          }
        }

        const leftover = frameReader.pending();
        if (leftover.trim()) {
          controller.enqueue(encoder.encode(normalizeSseEvent(parseSseFrame(leftover), states, policy)));
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  return {
    ...result,
    stream,
  };
}
