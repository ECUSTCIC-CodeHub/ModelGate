export type PlaygroundModel = {
  id: string;
  supports_vision: boolean;
  supported_protocols: string[];
};

export type PlaygroundKey = {
  key: string;
  key_id: number;
  name: string;
  source: "standing" | "fallback";
};

export type PlaygroundMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning: string;
  images: string[];
  status: "streaming" | "done" | "error" | "interrupted" | "stopped";
  error: string;
  createdAt: number;
  durationMs: number | null;
  firstTokenMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
};

export type PlaygroundProtocol = "chat_completions" | "responses" | "anthropic_messages";

export type PlaygroundConfig = {
  model: string;
  systemPrompt: string;
  protocol: PlaygroundProtocol;
  temperature: number;
  topP: number;
  maxTokens: number;
  stream: boolean;
  seed: string;
};

export const PLAYGROUND_PROTOCOL_LABEL: Record<PlaygroundProtocol, string> = {
  chat_completions: "Chat Completions",
  responses: "Responses",
  anthropic_messages: "Messages",
};

export const PLAYGROUND_ENDPOINT: Record<PlaygroundProtocol, string> = {
  chat_completions: "/api/v1/chat/completions",
  responses: "/api/v1/responses",
  anthropic_messages: "/api/v1/messages",
};

// 操练场只跑对话类协议：Embeddings / Images / Other 在这里没有对话界面可言。
const CONVERSATION_PROTOCOLS: PlaygroundProtocol[] = ["chat_completions", "responses", "anthropic_messages"];

export function isConversationProtocol(value: string): value is PlaygroundProtocol {
  return (CONVERSATION_PROTOCOLS as string[]).includes(value);
}

export function protocolForModel(model: PlaygroundModel | null, current: PlaygroundProtocol): PlaygroundProtocol {
  if (!model) return current;
  if (isConversationProtocol(current) && model.supported_protocols.includes(current)) return current;
  for (const protocol of CONVERSATION_PROTOCOLS) {
    if (model.supported_protocols.includes(protocol)) return protocol;
  }
  return current;
}

export const PLAYGROUND_DEFAULTS: PlaygroundConfig = {
  model: "",
  systemPrompt: "",
  protocol: "chat_completions",
  temperature: 0.7,
  topP: 1,
  maxTokens: 2048,
  stream: true,
  seed: "",
};

export const PLAYGROUND_STORAGE_KEY = "modelgate-playground-v1";

export const PLAYGROUND_NUMERIC_LIMITS = {
  temperature: { min: 0, max: 2, step: 0.1 },
  topP: { min: 0, max: 1, step: 0.05 },
  maxTokens: { min: 1, max: 131072, step: 1 },
  seed: { min: 0, max: 2147483647, step: 1 },
} as const;

// 按步长取整时不能直接用 Math.round(v/step)*step：0.7 会算成 0.7000000000000001，
// 这个尾巴会一路带进输入框和请求体。这里按步长的小数位用 toFixed 收口。
export function clampPlaygroundNumber(value: number, min: number, max: number, step: number) {
  if (!Number.isFinite(value)) return min;
  const clamped = Math.min(max, Math.max(min, value));
  if (step >= 1) return Math.round(clamped);
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  return Number((Math.round(clamped / step) * step).toFixed(decimals));
}
