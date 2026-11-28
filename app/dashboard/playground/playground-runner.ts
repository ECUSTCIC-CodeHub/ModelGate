import type { PlaygroundConfig, PlaygroundMessage } from "./playground-model";
import {
  buildPlaygroundRequest,
  decodePlaygroundPayload,
  readNonStreamResponse,
  type PlaygroundUsage,
} from "./playground-protocols";

export type PlaygroundRunHandlers = {
  signal: AbortSignal;
  onDelta: (patch: { text?: string; reasoning?: string }) => void;
  onUsage: (usage: PlaygroundUsage) => void;
  onEvent: (raw: string) => void;
};

export type PlaygroundRunResult = {
  text: string;
  reasoning: string;
  usage: PlaygroundUsage | null;
  firstTokenMs: number | null;
  interrupted: boolean;
};

export type PlaygroundRunParams = {
  key: string;
  config: PlaygroundConfig;
  messages: Pick<PlaygroundMessage, "role" | "content">[];
  images: string[];
  stream: boolean;
};

function networkErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("Failed to fetch") || message.includes("NetworkError")) {
    return "试跑请求没有到达网关：可能是网络中断，或该网关未放行当前站点的跨域调用。";
  }
  return message;
}

function isAbort(error: unknown) {
  return typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError";
}

// 上游在吐了一部分内容之后才报错：错误要显示出来，已经收到的正文也不能丢
export class PlaygroundUpstreamError extends Error {
  readonly partial: { text: string; reasoning: string; firstTokenMs: number | null };

  constructor(message: string, partial: { text: string; reasoning: string; firstTokenMs: number | null }) {
    super(message);
    this.name = "PlaygroundUpstreamError";
    this.partial = partial;
  }
}

async function readErrorDetail(response: Response) {
  let text = "";
  try {
    text = await response.text();
  } catch {
    return "";
  }
  const trimmed = text.trim();
  if (!trimmed) return "";
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      const error = record.error && typeof record.error === "object" ? record.error as Record<string, unknown> : null;
      if (typeof error?.message === "string") return error.message;
      if (typeof record.message === "string") return record.message;
    }
  } catch {
    // 非 JSON 时按纯文本截断展示
  }
  return trimmed.slice(0, 300);
}

// SSE 流只按 data: 行解析：三种协议的负载里都自带 type，event: 行忽略。
// 多行 data 按 SSE 规范拼成一行，否则跨行的 JSON 每一行都会解析失败。
export async function runPlayground(params: PlaygroundRunParams, handlers: PlaygroundRunHandlers): Promise<PlaygroundRunResult> {
  const request = buildPlaygroundRequest(params.config, params.messages, params.images);
  const startedAt = performance.now();
  let firstTokenMs: number | null = null;
  let text = "";
  let reasoning = "";
  let usage: PlaygroundUsage | null = null;
  let sawDone = false;
  let upstreamError = "";

  const applyEvent = (payload: Record<string, unknown>) => {
    for (const event of decodePlaygroundPayload(params.config.protocol, payload)) {
      if (event.type === "delta") {
        // 首字只认正文的第一个字符：推理内容先到不代表用户已经看到回复，
        // 把它算进首字会让「首字 8.4s」看起来比实际观感好，也掩盖了正文迟迟不出的问题。
        if (event.text) {
          if (firstTokenMs === null) firstTokenMs = Math.round(performance.now() - startedAt);
          text += event.text;
          handlers.onDelta({ text: event.text });
        }
        if (event.reasoning) {
          reasoning += event.reasoning;
          handlers.onDelta({ reasoning: event.reasoning });
        }
      } else if (event.type === "usage" && event.usage) {
        usage = event.usage;
        handlers.onUsage(event.usage);
      } else if (event.type === "done") {
        sawDone = true;
      } else if (event.type === "error" && event.message) {
        // 上游明确报错时先记下来，等循环走完再抛：直接在事件回调里抛会丢掉已攒下的正文
        upstreamError = event.message;
      }
    }
  };

  let response: Response;
  try {
    response = await fetch(request.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // 与各协议原生客户端保持一致：Anthropic 用 x-api-key，OpenAI 系用 Bearer
        ...(params.config.protocol === "anthropic_messages"
          ? { "x-api-key": params.key }
          : { Authorization: `Bearer ${params.key}` }),
      },
      body: JSON.stringify(request.body),
      signal: handlers.signal,
    });
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new Error(networkErrorMessage(error));
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw new Error(`网关返回 ${response.status}${detail ? `：${detail}` : ""}`);
  }

  if (!params.stream) {
    let payload: Record<string, unknown>;
    try {
      payload = await response.json() as Record<string, unknown>;
    } catch {
      throw new Error("响应不是合法 JSON，请确认所选协议与模型能力匹配。");
    }
    const parsed = readNonStreamResponse(params.config.protocol, payload);
    if (parsed.reasoning) handlers.onDelta({ reasoning: parsed.reasoning });
    if (parsed.text) handlers.onDelta({ text: parsed.text });
    if (parsed.usage) handlers.onUsage(parsed.usage);
    return { ...parsed, firstTokenMs: parsed.text ? Math.round(performance.now() - startedAt) : null, interrupted: false };
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error("当前浏览器不支持流式读取响应。");

  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let dataLines: string[] = [];

  // 一行一行地喂给解析器：空行表示一个事件结束，此时才把攒下的 data 行拼起来。
  const consumeLine = (line: string) => {
    if (line === "") {
      if (dataLines.length === 0) return;
      const raw = dataLines.join("\n");
      dataLines = [];
      if (raw.trim() === "[DONE]") {
        sawDone = true;
        return;
      }
      handlers.onEvent(raw);
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(raw.trim()) as Record<string, unknown>;
      } catch {
        return;
      }
      applyEvent(payload);
      return;
    }
    if (line.startsWith(":")) return;
    if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^\s/, ""));
  };

  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        consumeLine(buffer.slice(0, newline).replace(/\r$/, ""));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) consumeLine(buffer.replace(/\r$/, ""));
  } catch (error) {
    if (isAbort(error)) throw error;
    // 已经吐出一部分正文时按「中断」收尾，把已拿到的内容留在界面上
    if (text || reasoning) {
      return { text, reasoning, usage, firstTokenMs, interrupted: true };
    }
    throw error;
  } finally {
    reader.cancel().catch(() => undefined);
  }

  // 上游明确报错时说清楚原因，不能让界面上只剩一句「响应中断」
  if (upstreamError) throw new PlaygroundUpstreamError(upstreamError, { text, reasoning, firstTokenMs });

  return { text, reasoning, usage, firstTokenMs, interrupted: !sawDone };
}

