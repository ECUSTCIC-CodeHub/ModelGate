import {
  PLAYGROUND_DEFAULTS,
  PLAYGROUND_NUMERIC_LIMITS,
  PLAYGROUND_PARAM_FIELDS,
  PLAYGROUND_STORAGE_KEY,
  isConversationProtocol,
  type PlaygroundConfig,
  type PlaygroundNumberKey,
} from "./playground-model";

// v1 的 key 里存的是「永远有值」的裸数字，读不了就当没有；读到后统一落成 v2 再删掉旧 key，
// 免得一份历史配置永远留在浏览器里却没人再读
const LEGACY_STORAGE_KEY = "modelgate-playground-v1";

// 配置只存在浏览器本地：操练场不上传任何设置，换台设备就是默认值。
export function loadPlaygroundConfig(): PlaygroundConfig {
  if (typeof window === "undefined") return PLAYGROUND_DEFAULTS;
  try {
    const raw = window.localStorage.getItem(PLAYGROUND_STORAGE_KEY) ?? window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return PLAYGROUND_DEFAULTS;
    const config = normalizePlaygroundConfig(JSON.parse(raw));
    if (window.localStorage.getItem(LEGACY_STORAGE_KEY)) {
      savePlaygroundConfig(config);
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    }
    return config;
  } catch {
    return PLAYGROUND_DEFAULTS;
  }
}

export function savePlaygroundConfig(config: PlaygroundConfig) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PLAYGROUND_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 存不下不影响本次试跑，丢了只是下次回到默认值
  }
}

// 读取历史配置时只钳区间、不按步长吸附：用户手填的 0.75 不能因为刷新就变成 0.8。
// 只有整数型字段（step >= 1）需要取整。
function pickNumber(value: unknown, fallback: number, min: number, max: number, step: number): number {
  const num = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return step >= 1 ? Math.round(clamped) : Number(clamped.toFixed(6));
}

function draftKeyOf(key: PlaygroundNumberKey) {
  return PLAYGROUND_PARAM_FIELDS.find((field) => field.key === key)!.draftKey;
}

// 老版本把参数存成「永远有值」的裸数字（没有草稿字段），这类值当作草稿值接手，
// 但开关保持关闭：升级后等价于「一律不下发」，与操练场「默认不带参数」的约定一致。
function pickDraftValue(data: Record<string, unknown>, key: PlaygroundNumberKey): number {
  const limit = PLAYGROUND_NUMERIC_LIMITS[key];
  const draftKey = draftKeyOf(key);
  const fallback = PLAYGROUND_DEFAULTS[draftKey];
  const draft = data[draftKey];
  if (draft !== undefined && draft !== null) return pickNumber(draft, fallback, limit.min, limit.max, limit.step);
  const legacy = data[key];
  if (legacy !== undefined && legacy !== null) return pickNumber(legacy, fallback, limit.min, limit.max, limit.step);
  return fallback;
}

function pickToggleValue(data: Record<string, unknown>, key: PlaygroundNumberKey, legacy: boolean): number | null {
  // v1 没有开关概念，存的是「永远有值」的裸数字；升级后一律视为关闭，
  // 只把它接成草稿值，否则老用户一打开页面就带着一堆参数发请求
  if (legacy) return null;
  const limit = PLAYGROUND_NUMERIC_LIMITS[key];
  if (data[key] === null || data[key] === undefined) return null;
  const parsed = pickNumber(data[key], Number.NaN, limit.min, limit.max, limit.step);
  return Number.isFinite(parsed) ? parsed : null;
}

// seed 只留数字并截到 32 位整数上限，与输入框的钳制口径保持一致：
// 否则历史配置里的越界 seed 会让界面显示已开启、请求体却被丢弃
function pickSeedText(value: unknown) {
  if (typeof value !== "string") return "";
  const digits = value.replace(/[^\d]/g, "").slice(0, 10);
  if (digits === "") return "";
  return String(Math.min(Number(digits), PLAYGROUND_NUMERIC_LIMITS.seed.max));
}

// 旧版本可能落过非对话协议、超范围数值或脏字段，这里逐项收敛后再交回页面
export function normalizePlaygroundConfig(input: unknown): PlaygroundConfig {
  const data = input && typeof input === "object" ? input as Record<string, unknown> : {};
  // schemaVersion 缺失或小于 2 说明这份配置来自 v1：那时参数没有开关概念，
  // 一律按关闭处理，只把裸数字接手成草稿值，避免老用户一打开就带参数发请求
  const legacy = typeof data.schemaVersion !== "number" || data.schemaVersion < 2;
  const seedText = pickSeedText(data.seed);
  return {
    schemaVersion: 2,
    model: typeof data.model === "string" ? data.model.slice(0, 256) : "",
    systemPrompt: typeof data.systemPrompt === "string" ? data.systemPrompt : "",
    protocol: isConversationProtocol(data.protocol as string) ? data.protocol as PlaygroundConfig["protocol"] : PLAYGROUND_DEFAULTS.protocol,
    temperature: pickToggleValue(data, "temperature", legacy),
    temperatureDraft: pickDraftValue(data, "temperature"),
    topP: pickToggleValue(data, "topP", legacy),
    topPDraft: pickDraftValue(data, "topP"),
    frequencyPenalty: pickToggleValue(data, "frequencyPenalty", legacy),
    frequencyPenaltyDraft: pickDraftValue(data, "frequencyPenalty"),
    presencePenalty: pickToggleValue(data, "presencePenalty", legacy),
    presencePenaltyDraft: pickDraftValue(data, "presencePenalty"),
    maxTokens: pickToggleValue(data, "maxTokens", legacy),
    maxTokensDraft: pickDraftValue(data, "maxTokens"),
    seed: legacy ? "" : seedText,
    seedDraft: typeof data.seedDraft === "string" ? pickSeedText(data.seedDraft) : seedText,
    stream: typeof data.stream === "boolean" ? data.stream : PLAYGROUND_DEFAULTS.stream,
  };
}
