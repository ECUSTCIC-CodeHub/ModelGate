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

// 采样参数一律「可选」：null 表示不发送该字段，交给上游或渠道默认策略决定，
// 这样操练场再跑出来的结果才和客户端不带参数时一致。数字字段另存一份草稿值，
// 关掉开关再打开不会把用户调好的值丢掉。
export type PlaygroundConfig = {
  // 配置格式版本：2 起参数带开关与草稿字段，缺这个字段即视为更早的格式
  schemaVersion: number;
  model: string;
  systemPrompt: string;
  protocol: PlaygroundProtocol;
  temperature: number | null;
  temperatureDraft: number;
  topP: number | null;
  topPDraft: number;
  frequencyPenalty: number | null;
  frequencyPenaltyDraft: number;
  presencePenalty: number | null;
  presencePenaltyDraft: number;
  maxTokens: number | null;
  maxTokensDraft: number;
  seed: string;
  // seed 关掉后指针清空，但留一份草稿值，重新打开不会丢掉用户填过的整数
  seedDraft: string;
  stream: boolean;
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
  schemaVersion: 2,
  model: "",
  systemPrompt: "",
  protocol: "chat_completions",
  temperature: null,
  temperatureDraft: 0.7,
  topP: null,
  topPDraft: 1,
  frequencyPenalty: null,
  frequencyPenaltyDraft: 0,
  presencePenalty: null,
  presencePenaltyDraft: 0,
  maxTokens: null,
  maxTokensDraft: 2048,
  seed: "",
  // seed 关掉后指针清空，但留一份草稿值，重新打开不会丢掉用户填过的整数
  seedDraft: "",
  stream: true,
};

export const PLAYGROUND_STORAGE_KEY = "modelgate-playground-v2";

export const PLAYGROUND_NUMERIC_LIMITS = {
  temperature: { min: 0, max: 2, step: 0.1 },
  topP: { min: 0, max: 1, step: 0.05 },
  frequencyPenalty: { min: -2, max: 2, step: 0.1 },
  presencePenalty: { min: -2, max: 2, step: 0.1 },
  maxTokens: { min: 1, max: 131072, step: 1 },
  // seed 是 32 位整数，超过这个上限上游会直接 400，所以按上限截断
  seed: { min: 0, max: 2147483647, step: 1 },
} as const;

// 开关与草稿值的配对关系，参数面板与配置归一化都按这张表处理，避免各处手写字段名
export type PlaygroundToggleKey = "temperature" | "topP" | "frequencyPenalty" | "presencePenalty" | "maxTokens" | "seed";
export type PlaygroundDraftKey =
  | "temperatureDraft"
  | "topPDraft"
  | "frequencyPenaltyDraft"
  | "presencePenaltyDraft"
  | "maxTokensDraft";

// seed 是字符串（空串即不发送），不进这张数字字段表，单独处理
export type PlaygroundNumberKey = Exclude<PlaygroundToggleKey, "seed">;

export const PLAYGROUND_PARAM_FIELDS: Array<{
  key: PlaygroundNumberKey;
  draftKey: PlaygroundDraftKey;
  label: string;
}> = [
  { key: "temperature", draftKey: "temperatureDraft", label: "Temperature" },
  { key: "topP", draftKey: "topPDraft", label: "Top P" },
  { key: "frequencyPenalty", draftKey: "frequencyPenaltyDraft", label: "Frequency Penalty" },
  { key: "presencePenalty", draftKey: "presencePenaltyDraft", label: "Presence Penalty" },
  { key: "maxTokens", draftKey: "maxTokensDraft", label: "Max Tokens" },
];

// 每个字段在三种协议里能不能真正下发，界面与请求体拼装都以这张表为准：
// 惩罚项与 seed 属于 OpenAI 对话补全特有的字段，网关会从 chat_completions 转到
// responses / anthropic 的上游时把它们丢掉，原生 Responses 也没有这两个字段，
// 所以只在 chat_completions 下宣称生效，免得用户以为调了有用。
export const PLAYGROUND_PARAM_SUPPORT: Record<PlaygroundToggleKey, Record<PlaygroundProtocol, boolean>> = {
  temperature: { chat_completions: true, responses: true, anthropic_messages: true },
  topP: { chat_completions: true, responses: true, anthropic_messages: true },
  frequencyPenalty: { chat_completions: true, responses: false, anthropic_messages: false },
  presencePenalty: { chat_completions: true, responses: false, anthropic_messages: false },
  maxTokens: { chat_completions: true, responses: true, anthropic_messages: true },
  seed: { chat_completions: true, responses: false, anthropic_messages: false },
};

