import { gatewayDb, type DbUser } from "@/lib/core/db";
import { jsonError } from "@/lib/core/http";
import { getGatewaySettings } from "@/lib/core/settings";
import { listAccessibleModels } from "@/lib/gateway/model-access";
import { checkScopedUaRestrictions, checkUserAgentRestrictions, parseUaRestrictions } from "@/lib/gateway/ua-restrictions";

// 操练场的试跑令牌是用户自己的 sk-gw-*，服务端只挑选、不签发：
// 浏览器拿到它就直接打网关，因此鉴权、配额、限流、日志与渠道路由都走真实链路，
// 不会出现「网关里能跑、操练场里也能跑、真客户端却跑不通」的两套行为。
// 由此也意味着操练场的试跑会真实计入配额与日志，界面必须把这点讲清楚。
export const PLAYGROUND_NO_KEY_MESSAGE = "当前账号没有可用的 API Key，请先在「密钥管理」中创建一个。";

export const PLAYGROUND_NO_MODEL_MESSAGE = "当前账号还没有可访问的模型，请联系管理员分配。";

// 浏览器禁止脚本设置 User-Agent（fetch 会静默丢弃），操练场请求带的就是浏览器自己的 UA。
// 因此 UA 拦截规则必须按浏览器 UA 判定，否则预检放行、真实请求却被网关拦掉。
export const PLAYGROUND_UA_BLOCKED_MESSAGE = "当前浏览器的 User-Agent 命中全站拦截规则，无法用它调用网关。";

// 渠道/模型层规则与全站规则是两回事，提示必须分开说，否则用户会去翻错地方的设置
export const PLAYGROUND_UA_SCOPED_BLOCKED_MESSAGE =
  "当前浏览器的 User-Agent 被渠道或模型上的限制规则拦下，没有任何可用渠道能走。";

const KEY_POOL_LIMIT = 20;

const MAX_USER_AGENT_LENGTH = 512;

export type PlaygroundKeyRow = {
  id: number;
  key: string;
  name: string;
};

export type PlaygroundKeyPick = {
  key: PlaygroundKeyRow;
  source: "standing" | "fallback";
};

export type PlaygroundPreflight = {
  model: string;
  user_agent: string;
};

// key 按「没有正在被其它试跑占用」优先：preferred 由浏览器带回，用于在同一条时间线里
// 固定使用同一枚密钥（否则每次重试都会轮到另一枚，日志里会散成好几条指纹）。
export async function resolvePlaygroundKey(
  user: Pick<DbUser, "id" | "role" | "group_id" | "allowed_model_aliases">,
  preferredKeyId: number | null,
  busyKeys: string[],
): Promise<PlaygroundKeyPick | null> {
  const rows = await gatewayDb.query<PlaygroundKeyRow>(
    "SELECT id, `key`, name FROM `keys` WHERE user_id = ? AND enabled = 1 AND deleted_at IS NULL ORDER BY last_used_at DESC, id DESC LIMIT ?",
    [user.id, KEY_POOL_LIMIT],
  );
  if (rows.length === 0) return null;

  const busy = new Set(busyKeys);
  const preferred = preferredKeyId === null ? null : rows.find((row) => row.id === preferredKeyId) ?? null;
  if (preferred && !busy.has(preferred.key)) return { key: preferred, source: "standing" };

  for (const row of rows) {
    if (!busy.has(row.key)) return { key: row, source: "fallback" };
  }
  // 全部被占用时退回首选（没有首选就给最近使用的那枚）：
  // 并发两条试跑去同一枚密钥不会出错，只是日志里分不开，比直接拒绝更好。
  const next = preferred ?? rows[0];
  return { key: next, source: "fallback" };
}

export function playgroundKeyPayload(pick: PlaygroundKeyPick) {
  return {
    key: pick.key.key,
    key_id: pick.key.id,
    name: pick.key.name,
    source: pick.source,
  };
}

export function normalizePlaygroundUserAgent(raw: string | null): string {
  const value = (raw ?? "").trim().slice(0, MAX_USER_AGENT_LENGTH);
  return value;
}

type ModelUaRuleRow = {
  alias: string;
  channel_id: number;
  model_ua_restrictions: string | null;
  channel_ua_restrictions: string | null;
};

async function loadModelUaRules(aliases: string[]): Promise<Record<string, ModelUaRuleRow[]>> {
  if (aliases.length === 0) return {};
  const placeholders = aliases.map(() => "?").join(", ");
  const rows = await gatewayDb.query<ModelUaRuleRow>(
    `SELECT m.alias, m.channel_id, m.ua_restrictions AS model_ua_restrictions, c.ua_restrictions AS channel_ua_restrictions
     FROM models m
     JOIN channels c ON c.id = m.channel_id
     WHERE m.alias IN (${placeholders}) AND m.enabled = 1 AND c.enabled = 1
       AND m.deleted_at IS NULL AND c.deleted_at IS NULL`,
    aliases,
  );
  const grouped: Record<string, ModelUaRuleRow[]> = {};
  for (const row of rows) {
    (grouped[row.alias] ??= []).push(row);
  }
  return grouped;
}

function isChannelExcludedForUserAgent(userAgent: string, rows: ModelUaRuleRow[] | undefined, channelId: number) {
  if (!rows) return false;
  const row = rows.find((item) => item.channel_id === channelId);
  if (!row) return false;
  const scoped = checkScopedUaRestrictions(userAgent, row.channel_ua_restrictions, row.model_ua_restrictions);
  return scoped.matched && !scoped.allowed;
}

// 浏览器禁止脚本设置 User-Agent（fetch 会静默丢掉），操练场请求带的就是浏览器自己的 UA，
// 所以 UA 规则必须按它判定，否则预检放行、真实请求却被网关按渠道/模型规则拦掉。
// 网关在选路时先查全站规则，再把渠道层与模型层的规则叠加到每个候选渠道上，
// 预检要按同样条件「至少有一个渠道可走」才算通过。
export async function resolvePlaygroundPreflight(
  user: Pick<DbUser, "id" | "role" | "group_id" | "allowed_model_aliases">,
  userAgent: string,
): Promise<{ data: PlaygroundPreflight | null; error: string | null }> {
  const settings = await getGatewaySettings();
  const globalRules = parseUaRestrictions(settings.ua_restrictions);
  if (globalRules.length > 0) {
    const match = checkUserAgentRestrictions({ userAgent, globalRules, channelRules: [], modelRules: [] });
    if (match.matched && !match.allowed) return { data: null, error: PLAYGROUND_UA_BLOCKED_MESSAGE };
  }

  const models = await listAccessibleModels(user);
  if (models.length === 0) return { data: null, error: PLAYGROUND_NO_MODEL_MESSAGE };

  const scoped = await loadModelUaRules(models.map((model) => model.alias));
  for (const model of models) {
    for (const channel of model.channels) {
      if (isChannelExcludedForUserAgent(userAgent, scoped[model.alias], channel.channel_id)) continue;
      return { data: { model: model.alias, user_agent: userAgent }, error: null };
    }
  }
  return { data: null, error: PLAYGROUND_UA_SCOPED_BLOCKED_MESSAGE };
}

export function playgroundNoKeyResponse() {
  return jsonError(PLAYGROUND_NO_KEY_MESSAGE, 409);
}