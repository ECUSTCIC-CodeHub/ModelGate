import { gatewayDb } from "@/lib/core/db";
import { isDbCapacityError } from "@/lib/core/db/errors";
import { serializeRetryStatusCodes } from "@/lib/gateway/upstream-error";
import { clampStatusLightHours, clampUpstreamSyncIntervalMinutes } from "@/lib/shared/utils";
import { featureSettingsKey, modelGateFeatures, resolveRuntimeFeatures, runtimeFeatureDefaults, runtimeToggleableFeatures, type ModelGateFeature } from "@/lib/core/features";

const DEFAULTS = {
  registration_enabled: 1,
  upstream_retry_enabled: 1,
  upstream_retry_max_attempts: 3,
  upstream_retry_same_channel: 0,
  upstream_retry_status_codes: "",
  vision_fallback_enabled: 0,
  model_fallback_enabled: 0,
  quota_fallback_enabled: 0,
  model_status_light_1_hours: 1,
  model_status_light_2_hours: 2,
  model_status_light_3_hours: 3,
  default_model_is_public: 1,
} as const;

const GATEWAY_SETTINGS_CACHE_TTL_MS = 30_000;

export type GatewaySettings = {
  registration_enabled: number;
  password_login_enabled: number;
  upstream_retry_enabled: number;
  upstream_retry_max_attempts: number;
  upstream_retry_same_channel: number;
  upstream_retry_status_codes: string;
  upstream_circuit_breaker_enabled: number;
  upstream_strict_priority: number;
  vision_fallback_enabled: number;
  vision_fallback_alias: string;
  model_fallback_enabled: number;
  model_fallback_alias: string;
  quota_fallback_enabled: number;
  quota_fallback_alias: string;
  ua_restrictions: string;
  log_retention_days: number;
  log_auto_cleanup_enabled: number;
  oidc_enabled: number;
  oidc_issuer_url: string;
  oidc_client_id: string;
  oidc_client_secret: string;
  oidc_scopes: string;
  oidc_auto_register: number;
  oidc_button_text: string;
  oidc_group_expire_days: number;
  public_base_url: string;
  announcement_content: string;
  announcement_display_count: number;
  announcement_public_limit: number;
  access_guide_notice: string;
  webhook_secret: string;
  upstream_sync_enabled: number;
  upstream_sync_interval_minutes: number;
  request_size_limit_enabled: number;
  cors_enabled: number;
  icp_filing_number: string;
  public_security_filing_number: string;
  theme_color: string;
  logo_url: string;
  logo_square_url: string;
  feedback_url: string;
  repo_name: string;
  model_status_light_1_hours: number;
  model_status_light_2_hours: number;
  model_status_light_3_hours: number;
  top_users_visible: number;
  overview_global: number;
  default_model_is_public: number;
  model_brand_groups: string;
  default_appearance: "default" | "retro";
  default_mode: "light" | "dark" | "system";
  runtime_features: Record<string, boolean>;
};

export type ModelBrandGroup = {
  label: string;
  pattern: string;
};

export function parseModelBrandGroups(raw: string | null | undefined): ModelBrandGroup[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
      .map((item) => ({
        label: typeof item.label === "string" ? item.label : "",
        pattern: typeof item.pattern === "string" ? item.pattern : "",
      }))
      .filter((item) => item.label.trim() && item.pattern.trim());
  } catch {
    return [];
  }
}

let cachedGatewaySettings: { value: GatewaySettings; expiresAt: number } | null = null;

function positiveInt(value: string | null | undefined, fallback: number) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.trunc(num));
}

// 公开公告源条数上限的唯一真源：读写两侧、以及拼 SQL LIMIT 的消费方都必须经过这里。
// 下限不能省——SQLite 的 `LIMIT -1` 表示不限制，会退化成返回全表。
export function clampPublicLimit(value: string | number | null | undefined): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 20;
  return Math.min(100, Math.max(1, Math.trunc(num)));
}

function retentionDays(value: string | null | undefined): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(Math.trunc(num), 3650);
}

function clampOidcGroupExpireDays(value: string | null | undefined): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 30;
  if (num === 0) return 0;
  return Math.min(Math.trunc(num), 3650);
}

const OIDC_KEYS = [
  "oidc_enabled",
  "oidc_issuer_url",
  "oidc_client_id",
  "oidc_client_secret",
  "oidc_scopes",
  "oidc_auto_register",
  "oidc_button_text",
  "oidc_group_expire_days",
  "public_base_url",
] as const;

// 可运行时开关的功能对应的 settings 键（仅构建版本支持该功能时才参与配置）。
const RUNTIME_FEATURE_KEYS = ([
  "redeemCode",
] as const)
  .filter((feature) => modelGateFeatures[feature])
  .map((feature) => featureSettingsKey(feature));

const GATEWAY_KEYS = [
  "registration_enabled",
  "password_login_enabled",
  "upstream_retry_enabled",
  "upstream_retry_max_attempts",
  "upstream_retry_same_channel",
  "upstream_retry_status_codes",
  "upstream_circuit_breaker_enabled",
  "upstream_strict_priority",
  "vision_fallback_enabled",
  "vision_fallback_alias",
  "model_fallback_enabled",
  "model_fallback_alias",
  "quota_fallback_enabled",
  "quota_fallback_alias",
  "ua_restrictions",
  "log_retention_days",
  "log_auto_cleanup_enabled",
  ...OIDC_KEYS,
  "announcement_content",
  "announcement_display_count",
  "announcement_public_limit",
  "access_guide_notice",
  "webhook_secret",
  "upstream_sync_enabled",
  "upstream_sync_interval_minutes",
  "request_size_limit_enabled",
  "cors_enabled",
  "icp_filing_number",
  "public_security_filing_number",
  "theme_color",
  "logo_url",
  "logo_square_url",
  "feedback_url",
  "repo_name",
  "model_status_light_1_hours",
  "model_status_light_2_hours",
  "model_status_light_3_hours",
  "top_users_visible",
  "overview_global",
  "default_model_is_public",
  "model_brand_groups",
  "default_appearance",
  "default_mode",
  ...RUNTIME_FEATURE_KEYS,
] as const;

const SETTINGS_SELECT_SQL = `SELECT \`key\`, value FROM settings WHERE \`key\` IN (${GATEWAY_KEYS.map(() => "?").join(", ")})`;

async function readGatewaySettingsFromDb(): Promise<GatewaySettings> {
  const rows = await gatewayDb.query<{ key: string; value: string }>(SETTINGS_SELECT_SQL, [...GATEWAY_KEYS]);

  const map = new Map(rows.map((row) => [row.key, row.value]));

  return {
    registration_enabled: map.get("registration_enabled") === "0" ? 0 : 1,
    password_login_enabled: map.get("password_login_enabled") === "0" ? 0 : 1,
    upstream_retry_enabled: map.get("upstream_retry_enabled") === "0" ? 0 : 1,
    upstream_circuit_breaker_enabled: map.get("upstream_circuit_breaker_enabled") === "0" ? 0 : 1,
    upstream_strict_priority: map.get("upstream_strict_priority") === "1" ? 1 : 0,
    vision_fallback_enabled: map.get("vision_fallback_enabled") === "1" ? 1 : 0,
    vision_fallback_alias: map.get("vision_fallback_alias") ?? "",
    model_fallback_enabled: map.get("model_fallback_enabled") === "1" ? 1 : 0,
    model_fallback_alias: map.get("model_fallback_alias") ?? "",
    quota_fallback_enabled: map.get("quota_fallback_enabled") === "1" ? 1 : 0,
    quota_fallback_alias: map.get("quota_fallback_alias") ?? "",
    ua_restrictions: map.get("ua_restrictions") ?? "",
    log_retention_days: retentionDays(map.get("log_retention_days")),
    log_auto_cleanup_enabled: map.get("log_auto_cleanup_enabled") === "1" ? 1 : 0,
    upstream_retry_max_attempts: positiveInt(
      map.get("upstream_retry_max_attempts"),
      DEFAULTS.upstream_retry_max_attempts,
    ),
    upstream_retry_same_channel: map.get("upstream_retry_same_channel") === "1" ? 1 : DEFAULTS.upstream_retry_same_channel,
    upstream_retry_status_codes: map.get("upstream_retry_status_codes") ?? DEFAULTS.upstream_retry_status_codes,
    oidc_enabled: map.get("oidc_enabled") === "1" ? 1 : 0,
    oidc_issuer_url: map.get("oidc_issuer_url") ?? "",
    oidc_client_id: map.get("oidc_client_id") ?? "",
    oidc_client_secret: map.get("oidc_client_secret") ?? "",
    oidc_scopes: map.get("oidc_scopes") ?? "openid profile email",
    oidc_auto_register: map.get("oidc_auto_register") === "0" ? 0 : 1,
    oidc_button_text: map.get("oidc_button_text") || "OIDC 登录",
    oidc_group_expire_days: clampOidcGroupExpireDays(map.get("oidc_group_expire_days")),
    public_base_url: map.get("public_base_url") ?? "",
    announcement_content: map.get("announcement_content") ?? "",
    announcement_display_count: positiveInt(map.get("announcement_display_count"), 3),
    announcement_public_limit: clampPublicLimit(map.get("announcement_public_limit")),
    access_guide_notice: map.get("access_guide_notice") ?? "",
    webhook_secret: map.get("webhook_secret") ?? "",
    upstream_sync_enabled: map.get("upstream_sync_enabled") === "1" ? 1 : 0,
    upstream_sync_interval_minutes: clampUpstreamSyncIntervalMinutes(map.get("upstream_sync_interval_minutes")),
    // 上游未给该键加 seed 行，首次读取用代码默认值 true，直到管理员显式保存才落库
    request_size_limit_enabled: map.get("request_size_limit_enabled") === "0" ? 0 : 1,
    cors_enabled: map.get("cors_enabled") === "1" ? 1 : 0,
    icp_filing_number: map.get("icp_filing_number") ?? "",
    public_security_filing_number: map.get("public_security_filing_number") ?? "",
    theme_color: map.get("theme_color") ?? "",
    logo_url: map.get("logo_url") ?? "",
    logo_square_url: map.get("logo_square_url") ?? "",
    feedback_url: map.get("feedback_url") ?? "",
    repo_name: map.get("repo_name") ?? "",
    model_status_light_1_hours: clampStatusLightHours(map.get("model_status_light_1_hours"), DEFAULTS.model_status_light_1_hours),
    model_status_light_2_hours: clampStatusLightHours(map.get("model_status_light_2_hours"), DEFAULTS.model_status_light_2_hours),
    model_status_light_3_hours: clampStatusLightHours(map.get("model_status_light_3_hours"), DEFAULTS.model_status_light_3_hours),
    top_users_visible: map.get("top_users_visible") === "0" ? 0 : 1,
    overview_global: map.get("overview_global") === "0" ? 0 : 1,
    default_model_is_public: map.get("default_model_is_public") === "0" ? 0 : 1,
    model_brand_groups: map.get("model_brand_groups") ?? "",
    default_appearance: (map.get("default_appearance") as "default" | "retro") ?? "default",
    default_mode: (map.get("default_mode") as "light" | "dark" | "system") ?? "system",
    runtime_features: resolveRuntimeFeatures(Object.fromEntries(map)),
  };
}

export async function getGatewaySettings(): Promise<GatewaySettings> {
  const now = Date.now();
  if (cachedGatewaySettings && cachedGatewaySettings.expiresAt > now) {
    return cachedGatewaySettings.value;
  }

  try {
    const value = await readGatewaySettingsFromDb();
    cachedGatewaySettings = { value, expiresAt: now + GATEWAY_SETTINGS_CACHE_TTL_MS };
    return value;
  } catch (err) {
    // 设置本身容忍 TTL 内的陈旧值；池饱和时让所有读设置的路径一起失败只会放大事故，
    // 因此有上次读到的值就继续用。
    if (cachedGatewaySettings && isDbCapacityError(err)) {
      console.error("[settings] 数据库繁忙，沿用上次读取的设置:", err);
      return cachedGatewaySettings.value;
    }
    throw err;
  }
}

// 面向客户端的安全子集：名单与 settings key 都由服务端维护，不把全部设置暴露出去。
// 运行时功能开关直接影响菜单入口，客户端需要拿到服务端算好的值。
export async function getClientRuntimeFeatures(): Promise<Record<ModelGateFeature, boolean>> {
  const settings = await getGatewaySettings();
  const result = {} as Record<ModelGateFeature, boolean>;
  for (const feature of runtimeToggleableFeatures) {
    result[feature] = settings.runtime_features[feature] === true;
  }
  return result;
}

export async function setGatewaySettings(input: {
  registration_enabled: boolean;
  password_login_enabled: boolean;
  upstream_retry_enabled: boolean;
  upstream_retry_max_attempts: number;
  upstream_retry_same_channel: boolean;
  upstream_retry_status_codes?: number[];
  upstream_circuit_breaker_enabled: boolean;
  upstream_strict_priority: boolean;
  vision_fallback_enabled?: boolean;
  vision_fallback_alias?: string;
  model_fallback_enabled?: boolean;
  model_fallback_alias?: string;
  quota_fallback_enabled?: boolean;
  quota_fallback_alias?: string;
  ua_restrictions?: string;
  log_retention_days?: number;
  log_auto_cleanup_enabled?: boolean;
  oidc_enabled?: boolean;
  oidc_issuer_url?: string;
  oidc_client_id?: string;
  oidc_client_secret?: string;
  oidc_scopes?: string;
  oidc_auto_register?: boolean;
  oidc_button_text?: string;
  oidc_group_expire_days?: number;
  public_base_url?: string;
  announcement_content?: string;
  announcement_display_count?: number;
  announcement_public_limit?: number;
  access_guide_notice?: string;
  webhook_secret?: string;
  upstream_sync_enabled?: boolean;
  upstream_sync_interval_minutes?: number;
  request_size_limit_enabled?: boolean;
  cors_enabled?: boolean;
  icp_filing_number?: string;
  public_security_filing_number?: string;
  theme_color?: string;
  logo_url?: string;
  logo_square_url?: string;
  feedback_url?: string;
  repo_name?: string;
  model_status_light_1_hours?: number;
  model_status_light_2_hours?: number;
  model_status_light_3_hours?: number;
  top_users_visible?: boolean;
  overview_global?: boolean;
  default_model_is_public?: boolean;
  model_brand_groups?: string;
  default_appearance?: "default" | "retro";
  default_mode?: "light" | "dark" | "system";
  runtime_features?: Record<string, boolean>;
}) {
  const values: Record<string, string> = {
    registration_enabled: input.registration_enabled ? "1" : "0",
    password_login_enabled: input.password_login_enabled ? "1" : "0",
    upstream_retry_enabled: input.upstream_retry_enabled ? "1" : "0",
    upstream_circuit_breaker_enabled: input.upstream_circuit_breaker_enabled ? "1" : "0",
    upstream_strict_priority: input.upstream_strict_priority ? "1" : "0",
    vision_fallback_enabled: input.vision_fallback_enabled ? "1" : "0",
    vision_fallback_alias: input.vision_fallback_alias?.trim() ?? "",
    model_fallback_enabled: input.model_fallback_enabled ? "1" : "0",
    model_fallback_alias: input.model_fallback_alias?.trim() ?? "",
    quota_fallback_enabled: input.quota_fallback_enabled ? "1" : "0",
    quota_fallback_alias: input.quota_fallback_alias?.trim() ?? "",
    ua_restrictions: input.ua_restrictions ?? "",
    upstream_retry_max_attempts: String(Math.max(1, Math.trunc(input.upstream_retry_max_attempts))),
    upstream_retry_same_channel: input.upstream_retry_same_channel ? "1" : "0",
  };
  // 空数组表示「未配置」，回落代码内置默认；有值才写入。落库形态与渠道列共用同一实现。
  if (input.upstream_retry_status_codes !== undefined) {
    values.upstream_retry_status_codes = serializeRetryStatusCodes(input.upstream_retry_status_codes) ?? "";
  }

  if (input.log_retention_days !== undefined) values.log_retention_days = String(Math.max(0, Math.min(3650, Math.trunc(input.log_retention_days))));
  if (input.log_auto_cleanup_enabled !== undefined) values.log_auto_cleanup_enabled = input.log_auto_cleanup_enabled ? "1" : "0";
  if (input.oidc_enabled !== undefined) values.oidc_enabled = input.oidc_enabled ? "1" : "0";
  if (input.oidc_issuer_url !== undefined) values.oidc_issuer_url = input.oidc_issuer_url.trim();
  if (input.oidc_client_id !== undefined) values.oidc_client_id = input.oidc_client_id.trim();
  if (input.oidc_client_secret !== undefined) values.oidc_client_secret = input.oidc_client_secret.trim();
  if (input.oidc_scopes !== undefined) values.oidc_scopes = input.oidc_scopes.trim() || "openid profile email";
  if (input.oidc_auto_register !== undefined) values.oidc_auto_register = input.oidc_auto_register ? "1" : "0";
  if (input.oidc_button_text !== undefined) values.oidc_button_text = input.oidc_button_text.trim() || "OIDC 登录";
  if (input.oidc_group_expire_days !== undefined) values.oidc_group_expire_days = String(Math.min(3650, Math.max(0, Math.trunc(input.oidc_group_expire_days))));
  if (input.public_base_url !== undefined) values.public_base_url = input.public_base_url.trim().replace(/\/+$/, "");
  if (input.announcement_content !== undefined) values.announcement_content = input.announcement_content;
  if (input.announcement_display_count !== undefined) values.announcement_display_count = String(Math.max(1, Math.trunc(input.announcement_display_count)));
  if (input.announcement_public_limit !== undefined) values.announcement_public_limit = String(clampPublicLimit(input.announcement_public_limit));
  if (input.access_guide_notice !== undefined) values.access_guide_notice = input.access_guide_notice;
  if (input.webhook_secret !== undefined) values.webhook_secret = input.webhook_secret.trim();
  if (input.upstream_sync_enabled !== undefined) values.upstream_sync_enabled = input.upstream_sync_enabled ? "1" : "0";
  if (input.upstream_sync_interval_minutes !== undefined) values.upstream_sync_interval_minutes = String(clampUpstreamSyncIntervalMinutes(input.upstream_sync_interval_minutes));
  if (input.request_size_limit_enabled !== undefined) values.request_size_limit_enabled = input.request_size_limit_enabled ? "1" : "0";
  if (input.cors_enabled !== undefined) values.cors_enabled = input.cors_enabled ? "1" : "0";
  if (input.icp_filing_number !== undefined) values.icp_filing_number = input.icp_filing_number.trim();
  if (input.public_security_filing_number !== undefined) values.public_security_filing_number = input.public_security_filing_number.trim();
  if (input.theme_color !== undefined) values.theme_color = input.theme_color.trim();
  if (input.logo_url !== undefined) values.logo_url = input.logo_url.trim();
  if (input.logo_square_url !== undefined) values.logo_square_url = input.logo_square_url.trim();
  if (input.feedback_url !== undefined) values.feedback_url = input.feedback_url.trim();
  if (input.repo_name !== undefined) values.repo_name = input.repo_name.trim();
  if (input.model_status_light_1_hours !== undefined) values.model_status_light_1_hours = String(clampStatusLightHours(input.model_status_light_1_hours, DEFAULTS.model_status_light_1_hours));
  if (input.model_status_light_2_hours !== undefined) values.model_status_light_2_hours = String(clampStatusLightHours(input.model_status_light_2_hours, DEFAULTS.model_status_light_2_hours));
  if (input.model_status_light_3_hours !== undefined) values.model_status_light_3_hours = String(clampStatusLightHours(input.model_status_light_3_hours, DEFAULTS.model_status_light_3_hours));
  if (input.top_users_visible !== undefined) values.top_users_visible = input.top_users_visible ? "1" : "0";
  if (input.overview_global !== undefined) values.overview_global = input.overview_global ? "1" : "0";
  if (input.default_model_is_public !== undefined) values.default_model_is_public = input.default_model_is_public ? "1" : "0";
  if (input.model_brand_groups !== undefined) values.model_brand_groups = input.model_brand_groups;
  if (input.default_appearance !== undefined) values.default_appearance = input.default_appearance;
  if (input.default_mode !== undefined) values.default_mode = input.default_mode;
  for (const feature of Object.keys(runtimeFeatureDefaults)) {
    const next = input.runtime_features?.[feature];
    if (typeof next === "boolean") values[featureSettingsKey(feature as keyof typeof modelGateFeatures)] = next ? "1" : "0";
  }

  const isMysql = await gatewayDb.getDriver() === "mysql";
  const upsertSql = isMysql
    ? `INSERT INTO settings (\`key\`, value, updated_at)
       VALUES (?, ?, CURRENT_TIMESTAMP)
       ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = CURRENT_TIMESTAMP`
    : `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = CURRENT_TIMESTAMP`;

  await gatewayDb.transaction(async (tx) => {
    for (const [key, val] of Object.entries(values)) {
      await tx.execute(upsertSql, [key, val]);
    }
  });

  cachedGatewaySettings = null;
}
