import {
  PLAYGROUND_DEFAULTS,
  PLAYGROUND_STORAGE_KEY,
  clampPlaygroundNumber,
  isConversationProtocol,
  type PlaygroundConfig,
} from "./playground-model";

// 配置只存在浏览器本地：操练场不上传任何设置，换台设备就是默认值。
export function loadPlaygroundConfig(): PlaygroundConfig {
  if (typeof window === "undefined") return PLAYGROUND_DEFAULTS;
  try {
    const raw = window.localStorage.getItem(PLAYGROUND_STORAGE_KEY);
    if (!raw) return PLAYGROUND_DEFAULTS;
    return normalizePlaygroundConfig(JSON.parse(raw));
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

function pickNumber(value: unknown, fallback: number, min: number, max: number, step: number): number {
  const num = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  return clampPlaygroundNumber(num, min, max, step);
}

// 旧版本可能落过非对话协议、超范围数值或脏字段，这里逐项收敛，
// 避免一份历史 localStorage 让页面一打开就带着越界参数发请求。
export function normalizePlaygroundConfig(input: unknown): PlaygroundConfig {
  const data = input && typeof input === "object" ? input as Record<string, unknown> : {};
  return {
    model: typeof data.model === "string" ? data.model.slice(0, 256) : "",
    systemPrompt: typeof data.systemPrompt === "string" ? data.systemPrompt : "",
    protocol: isConversationProtocol(data.protocol as string) ? data.protocol as PlaygroundConfig["protocol"] : PLAYGROUND_DEFAULTS.protocol,
    temperature: pickNumber(data.temperature, PLAYGROUND_DEFAULTS.temperature, 0, 2, 0.1),
    topP: pickNumber(data.topP, PLAYGROUND_DEFAULTS.topP, 0, 1, 0.05),
    maxTokens: pickNumber(data.maxTokens, PLAYGROUND_DEFAULTS.maxTokens, 1, 131072, 1),
    stream: typeof data.stream === "boolean" ? data.stream : PLAYGROUND_DEFAULTS.stream,
    seed: typeof data.seed === "string" ? data.seed.replace(/[^\d]/g, "").slice(0, 10) : "",
  };
}
