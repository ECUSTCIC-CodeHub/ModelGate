export async function fetchPlaygroundSession(preferredKeyId: number | null, busyKeys: string[]) {
  return fetch("/api/user/playground/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    body: JSON.stringify({ preferred_key_id: preferredKeyId, busy_keys: busyKeys }),
  });
}

export async function fetchPlaygroundPreflight() {
  return fetch("/api/user/playground/preflight", { cache: "no-store", credentials: "same-origin" });
}

// 回放只看日志指标：网关不保存请求正文，拿不回上一轮的对话内容。
export type PlaygroundReplayLog = {
  id: number;
  model_alias: string | null;
  real_model: string | null;
  status_code: number;
  stream: boolean;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  latency_ms: number | null;
  first_token_latency_ms: number | null;
  error_message: string | null;
  created_at: string;
};

export type PlaygroundReplayResponse = {
  latest: PlaygroundReplayLog;
  last_success_id: number | null;
  history: Array<{
    id: number;
    status_code: number;
    total_tokens: number | null;
    latency_ms: number | null;
    created_at: string;
  }>;
};

export async function fetchPlaygroundReplay(payload: { key_id: number | null; model: string }) {
  const response = await fetch("/api/user/playground/replay", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const payloadJson = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    return { ok: false as const, message: payloadJson?.error?.message ?? "读取历史请求失败。" };
  }
  const data = await response.json().catch(() => null) as { data?: PlaygroundReplayResponse } | null;
  if (!data?.data) return { ok: false as const, message: "读取历史请求失败。" };
  return { ok: true as const, replay: data.data };
}
