export const dynamic = "force-dynamic";

import { z } from "zod";
import { gatewayDb } from "@/lib/core/db";
import { modelGateFeatures } from "@/lib/core/features";
import { ensureAdmin, ensureAdminWeb } from "@/lib/auth/guards";
import { jsonError, jsonOk } from "@/lib/core/http";
import { GATEWAY_PROTOCOLS, normalizeSupportedProtocols, stringifySupportedProtocols } from "@/lib/gateway/protocols";
import { isValidProxyUrl, normalizeProxyUrl } from "@/lib/gateway/upstream-proxy";
import { validateUaRestrictionRules } from "@/lib/gateway/ua-restrictions";
import { toLocalDatetime, validateTimeRestrictions, normalizeTimeRestrictions } from "@/lib/gateway/channel-time";
import { disableExpiredChannels } from "@/lib/gateway/channel-expiry";
import { disableExpiredModels } from "@/lib/gateway/model-expiry";
import { maskApiKey } from "@/lib/shared/redact";
import { resolveChannelOwnerId, resolveChannelOwnerIds } from "@/lib/services/channel-ownership";
import type { ModelRow } from "@/app/dashboard/channels/channel-model";
import { readJsonBodyCapped } from "@/lib/core/request-body";
import { stringifyCustomHeaders, stringifyHeaderMappings, validateCustomHeaders, validateHeaderMappings } from "@/lib/gateway/custom-headers";
import { stringifyRequestBodyOmit, validateRequestBodyOmit } from "@/lib/gateway/request-body-omit";
import { stringifyAutoSyncExcludes, validateAutoSyncExcludes } from "@/lib/gateway/channel-sync-exclude";
import { validatePeriodCycles, serializePeriodCycles } from "@/lib/gateway/period-cycles";
import { normalizeMultiplierSchedules, parseMultiplierSchedules, validateMultiplierSchedules } from "@/lib/gateway/multiplier-schedule";
import { serializeRetryStatusCodes } from "@/lib/gateway/upstream-error";
import { QUOTA_MODES } from "@/lib/gateway/quota-mode";
import { syncAutoWhitelistAliases } from "@/lib/services/model-whitelist-sync";

const proxyUrlSchema = z.string().max(1000).optional().refine(isValidProxyUrl);

// 请求体传 object、响应回 JSON 字符串（类型不对称的既有契约）；
// 这里只做「是否可解析成键值对」的粗校验，细则交给 validateCustomHeaders，以便复用同一套中文文案
const customHeadersSchema = z.record(z.string(), z.string()).nullable().optional();

const createSchema = z.object({
  name: z.string().min(1),
  base_url: z.string().url(),
  api_key: z.string().optional(),
  api_key_private: z.boolean().optional(),
  supported_protocols: z.array(z.enum(GATEWAY_PROTOCOLS)).min(1).optional(),
  user_agent: z.string().max(500).optional(),
  proxy_url: proxyUrlSchema,
  enabled: z.boolean().optional(),
  weight: z.number().int().min(1).optional(),
  max_concurrency: z.number().int().min(1).optional(),
  timeout: z.number().int().min(1).optional(),
  quota_mode: z.enum(QUOTA_MODES).optional(),
  quota_tokens: z.number().int().min(0).nullable().optional(),
  quota_requests: z.number().int().min(0).nullable().optional(),
  period_cycles: z.unknown().optional(),
  force_include_usage: z.boolean().optional(),
  // 参与上游模型定时同步；未开启的渠道不进定时同步集合
  auto_sync_models: z.boolean().optional(),
  // 定时同步要跳过的上游模型 ID（支持 * 通配）；只影响定时任务，手动同步不读该字段
  auto_sync_exclude: z.array(z.string()).max(50).nullable().optional(),
  ua_restrictions: z.string().max(20000).optional(),
  expires_at: z.string().max(32).nullable().optional(),
  time_restrictions: z.string().max(20000).optional(),
  custom_headers: customHeadersSchema,
  // 细则同 custom_headers：这里只校验形态，语义交给 validateHeaderMappings
  header_mappings: z.array(z.object({ from: z.string(), to: z.string() })).nullable().optional(),
  request_body_omit: z.array(z.string()).optional(),
  group_name: z.string().max(64).nullable().optional(),
  retry_status_codes: z.array(z.number().int().min(400).max(599)).max(64).nullable().optional(),
  multiplier_schedules: z.unknown().optional(),
  models: z
    .array(
      z.object({
        alias: z.string().min(1),
        real_model: z.string().min(1),
        upstream_protocol: z.enum(GATEWAY_PROTOCOLS).optional(),
        supported_protocols: z.array(z.enum(GATEWAY_PROTOCOLS)).optional(),
        copilot_compatibility: z.boolean().optional(),
        supports_vision: z.boolean().optional(),
        is_public: z.boolean().optional(),
        enabled: z.boolean().optional(),
        weight: z.number().int().min(1).optional(),
        token_multiplier: z.number().min(0).max(100).optional(),
        request_multiplier: z.number().min(0).max(100).optional(),
        max_concurrency: z.number().int().min(0).optional(),
        quota_mode: z.enum(["follow_group", "bypass_group", "independent", "dual"]).optional(),
        period_cycles: z.unknown().optional(),
        multiplier_schedules: z.unknown().optional(),
      }),
    )
    .optional(),
});

// 模型列表要回填编辑抽屉，字段必须覆盖 ModelRow 的全部键。
// 此前这里是手写列清单，新增列时容易漏掉、且类型断言不会报错，
// 曾因此漏掉 system_prompt（抽屉显示为空，保存后还会把已存值清成 NULL）。
// 现用 satisfies 建立编译期约束：ModelRow 新增字段而此处未同步时会直接报错。
const MODEL_ROW_COLUMNS = [
  "id",
  "alias",
  "real_model",
  "channel_id",
  "upstream_protocol",
  "supported_protocols",
  "copilot_compatibility",
  "supports_vision",
  "is_public",
  "enabled",
  "weight",
  "token_multiplier",
  "request_multiplier",
  "max_concurrency",
  "quota_mode",
  "quota_tokens",
  "quota_requests",
  "period_cycles",
  "multiplier_schedules",
  "ua_restrictions",
  "expires_at",
  "system_prompt",
  "retry_status_codes",
] as const satisfies readonly (keyof ModelRow & string)[];

// 反向约束：ModelRow 的每个键都必须出现在列清单中，漏一个即编译失败
type MissingModelRowColumn = Exclude<keyof ModelRow, (typeof MODEL_ROW_COLUMNS)[number]>;
const modelRowColumnsComplete: MissingModelRowColumn extends never ? true : never = true;
void modelRowColumnsComplete;

// created_at 供排序展示使用，不属于 ModelRow
const MODEL_LIST_COLUMNS = [...MODEL_ROW_COLUMNS, "created_at"].join(", ");

export async function GET(request: Request) {
  const guard = await ensureAdmin(request);
  if ("error" in guard) return guard.error;

  // 设置页等处只需要渠道级字段时用 include_models=0，避免为几列信息扫描整张 models 表
  const includeModels = new URL(request.url).searchParams.get("include_models") !== "0";
  const channels = await gatewayDb.query<Record<string, unknown> & { id: number }>("SELECT c.*, u.username AS created_by_username FROM channels c LEFT JOIN users u ON u.id = c.created_by WHERE c.deleted_at IS NULL ORDER BY c.id DESC");
  const models = includeModels
    ? await gatewayDb.query<ModelRow & { created_at: string }>(`SELECT ${MODEL_LIST_COLUMNS} FROM models WHERE deleted_at IS NULL ORDER BY id DESC`)
    : [];

  const grouped = new Map<number, typeof models>();
  for (const model of models) {
    const list = grouped.get(model.channel_id) ?? [];
    list.push(model);
    grouped.set(model.channel_id, list);
  }

  const currentUserId = guard.auth.user.id;
  const ownerIds = await resolveChannelOwnerIds(
    channels.map((channel) => (channel as { created_by?: number | null }).created_by ?? null),
  );
  const rows = channels.map((channel) => {
    const createdBy = (channel as { created_by?: number | null }).created_by ?? null;
    const isPrivate = (channel as { api_key_private?: number | null }).api_key_private === 1;
    // 与 [id] 的写入判定保持同一口径：添加人失效的渠道视为无主，任意管理员可接管
    const ownerId = createdBy !== null && ownerIds.has(createdBy) ? createdBy : null;
    const isOwner = ownerId !== null && ownerId === currentUserId;
    const canView = !isPrivate || ownerId === null || isOwner;
    const canManagePrivacy = ownerId === null || isOwner;
    return {
      ...channel,
      api_key: canView ? maskApiKey(channel.api_key as string | null) : null,
      // 渠道分时档是模型定价的一层，模型侧展示生效倍率时必须知道这一层配了什么，否则界面上只会凭空多出一个倍率。
      // 解析后的档位随列表下发，前端不必再各写一遍 JSON 解析。
      multiplier_schedule_list: parseMultiplierSchedules((channel as { multiplier_schedules?: string | null }).multiplier_schedules ?? null),
      can_view_api_key: canView,
      can_manage_api_key_privacy: canManagePrivacy,
      models: grouped.get(channel.id) ?? [],
    };
  });
  return jsonOk({ data: rows });
}

export async function POST(request: Request) {
  const guard = await ensureAdminWeb(request);
  if ("error" in guard) return guard.error;

  const body = await readJsonBodyCapped(request);
  if (!body.ok) return jsonError("请求体过大", 413);
  const parsed = createSchema.safeParse(body.data);
  if (!parsed.success) return jsonError("请求参数不正确", 400);

  if (parsed.data.ua_restrictions !== undefined && parsed.data.ua_restrictions.trim() !== "") {
    const validation = validateUaRestrictionRules(parsed.data.ua_restrictions);
    if (!validation.valid) return jsonError(validation.error, 400);
  }

  let timeRestrictions = "";
  if (parsed.data.time_restrictions !== undefined && parsed.data.time_restrictions.trim() !== "") {
    const validation = validateTimeRestrictions(parsed.data.time_restrictions);
    if (!validation.valid) return jsonError(validation.error, 400);
    timeRestrictions = normalizeTimeRestrictions(validation.windows);
  }

  const periodCyclesResult = validatePeriodCycles(parsed.data.period_cycles);
  if (!periodCyclesResult.valid) return jsonError(periodCyclesResult.error, 400);
  // 精简版不落库周期档：该版本没有周期配额判定，存进去只会是一份永远不生效的数据。
  const periodCycles = modelGateFeatures.periodQuota
    ? serializePeriodCycles(periodCyclesResult.cycles ?? []) || null
    : null;

  const channelSchedulesResult = validateMultiplierSchedules(parsed.data.multiplier_schedules ?? []);
  if (!channelSchedulesResult.valid) return jsonError(channelSchedulesResult.error, 400);
  const channelMultiplierSchedules = modelGateFeatures.periodQuota
    ? normalizeMultiplierSchedules(channelSchedulesResult.schedules) || null
    : null;

  let expiresAt: string | null = null;
  const expiresRaw = parsed.data.expires_at?.trim() ?? "";
  if (expiresRaw) {
    const t = new Date(expiresRaw.replace(" ", "T")).getTime();
    if (Number.isNaN(t)) return jsonError("过期时间格式不正确", 400);
    expiresAt = toLocalDatetime(new Date(expiresRaw));
  }

  const supportedProtocols = normalizeSupportedProtocols(parsed.data.supported_protocols);
  const modelPeriodCycles: Array<string | null> = [];
  const modelMultiplierSchedules: Array<string | null> = [];
  for (const model of parsed.data.models ?? []) {
    const upstreamProtocol = model.upstream_protocol ?? supportedProtocols[0] ?? "chat_completions";
    if (!supportedProtocols.includes(upstreamProtocol)) {
      return jsonError("模型草稿包含渠道不支持的上游协议", 400);
    }
    const cyclesResult = validatePeriodCycles(model.period_cycles);
    if (!cyclesResult.valid) return jsonError(cyclesResult.error, 400);
    const schedulesResult = validateMultiplierSchedules(model.multiplier_schedules);
    if (!schedulesResult.valid) return jsonError(schedulesResult.error, 400);
    modelPeriodCycles.push(modelGateFeatures.periodQuota ? serializePeriodCycles(cyclesResult.cycles ?? []) || null : null);
    modelMultiplierSchedules.push(modelGateFeatures.periodQuota ? normalizeMultiplierSchedules(schedulesResult.schedules) || null : null);
  }

  const customHeadersResult = validateCustomHeaders(parsed.data.custom_headers);
  if (!customHeadersResult.ok) return jsonError(customHeadersResult.error, 400);
  const requestBodyOmitResult = validateRequestBodyOmit(parsed.data.request_body_omit);
  if (!requestBodyOmitResult.ok) return jsonError(requestBodyOmitResult.error, 400);
  const headerMappingsResult = validateHeaderMappings(parsed.data.header_mappings);
  if (!headerMappingsResult.ok) return jsonError(headerMappingsResult.error, 400);
  const autoSyncExcludesResult = validateAutoSyncExcludes(parsed.data.auto_sync_exclude ?? []);
  if (!autoSyncExcludesResult.ok) return jsonError(autoSyncExcludesResult.error, 400);

  const channelId = await gatewayDb.transaction(async (tx) => {
    const channelEnabled = parsed.data.enabled === false ? 0 : 1;
    const result = await tx
      .execute(
        `INSERT INTO channels (name, base_url, api_key, supported_protocols, user_agent, proxy_url, enabled, weight, max_concurrency, timeout, quota_mode, quota_tokens, quota_requests, period_cycles, force_include_usage, ua_restrictions, expires_at, time_restrictions, custom_headers, request_body_omit, group_name, retry_status_codes, header_mappings, multiplier_schedules, created_by, api_key_private, auto_sync_models, auto_sync_exclude)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          parsed.data.name,
          parsed.data.base_url,
          parsed.data.api_key,
          stringifySupportedProtocols(supportedProtocols),
          parsed.data.user_agent?.trim() ?? "",
          normalizeProxyUrl(parsed.data.proxy_url),
          channelEnabled,
          parsed.data.weight ?? 1,
          parsed.data.max_concurrency ?? 64,
          parsed.data.timeout ?? 60,
          parsed.data.quota_mode ?? "dual",
          parsed.data.quota_tokens ?? null,
          parsed.data.quota_requests ?? null,
          periodCycles,
          parsed.data.force_include_usage === false ? 0 : 1,
          parsed.data.ua_restrictions?.trim() ?? "",
          expiresAt,
          timeRestrictions,
          stringifyCustomHeaders(customHeadersResult.headers),
          stringifyRequestBodyOmit(requestBodyOmitResult.fields),
          parsed.data.group_name?.trim() || null,
          serializeRetryStatusCodes(parsed.data.retry_status_codes),
          stringifyHeaderMappings(headerMappingsResult.mappings),
          channelMultiplierSchedules,
          guard.auth.user.id,
          parsed.data.api_key_private === true ? 1 : 0,
          parsed.data.auto_sync_models === true ? 1 : 0,
          stringifyAutoSyncExcludes(autoSyncExcludesResult.patterns),
        ],
      );

    const channelId = Number(result.lastInsertRowid);
    for (const [index, model] of (parsed.data.models ?? []).entries()) {
      const upstreamProtocol = model.upstream_protocol ?? supportedProtocols[0] ?? "chat_completions";
      const modelProtocols = normalizeSupportedProtocols(model.supported_protocols);
      const validModelProtocols = modelProtocols.filter((p) => supportedProtocols.includes(p));
      const finalModelProtocols = validModelProtocols.length > 0 ? validModelProtocols : [upstreamProtocol];
      await tx
        .execute(
          `INSERT INTO models (alias, real_model, channel_id, upstream_protocol, supported_protocols, copilot_compatibility, supports_vision, is_public, enabled, weight, token_multiplier, request_multiplier, max_concurrency, quota_mode, period_cycles, multiplier_schedules)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            model.alias,
            model.real_model,
            channelId,
            upstreamProtocol,
            stringifySupportedProtocols(finalModelProtocols),
            model.copilot_compatibility === true ? 1 : 0,
            model.supports_vision === true ? 1 : 0,
            model.is_public === false ? 0 : 1,
            channelEnabled === 1 && model.enabled !== false ? 1 : 0,
            model.weight ?? 1,
            model.token_multiplier ?? 1,
            model.request_multiplier ?? 1,
            model.max_concurrency ?? 0,
            model.quota_mode ?? "follow_group",
            modelPeriodCycles[index],
            modelMultiplierSchedules[index],
          ],
        );
    }

    await disableExpiredChannels(tx);
    await disableExpiredModels(tx);

    return channelId;
  });

  // 渠道创建时带出的非公开模型同样触发自动白名单，与单条模型创建保持同一行为
  const nonPublicAliases = (parsed.data.models ?? [])
    .filter((model) => model.is_public === false)
    .map((model) => model.alias);
  if (nonPublicAliases.length > 0) {
    await syncAutoWhitelistAliases(nonPublicAliases);
  }

  const row = await gatewayDb.queryOne("SELECT * FROM channels WHERE id = ? AND deleted_at IS NULL", [channelId]);
  const createdRow = row as { created_by?: number | null; api_key?: string | null; api_key_private?: number | null } | undefined;
  const createdOwnerId = await resolveChannelOwnerId(createdRow?.created_by ?? null);
  const createdIsOwner = createdOwnerId !== null && createdOwnerId === guard.auth.user.id;
  const canViewCreated = createdRow?.api_key_private !== 1 || createdOwnerId === null || createdIsOwner;
  const canManageCreated = createdOwnerId === null || createdIsOwner;
  return jsonOk(
    {
      message: "渠道创建成功。",
      data: createdRow
        ? {
            ...createdRow,
            api_key: canViewCreated ? maskApiKey(createdRow.api_key) : null,
            can_view_api_key: canViewCreated,
            can_manage_api_key_privacy: canManageCreated,
          }
        : row,
    },
    201,
  );
}
