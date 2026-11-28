export const dynamic = "force-dynamic";

import { z } from "zod";
import { gatewayDb } from "@/lib/core/db";
import { modelGateFeatures } from "@/lib/core/features";
import { ensureAdminWeb } from "@/lib/auth/guards";
import { jsonError, jsonOk } from "@/lib/core/http";
import { GATEWAY_PROTOCOLS, normalizeSupportedProtocols, parseSupportedProtocols, stringifySupportedProtocols } from "@/lib/gateway/protocols";
import { isValidProxyUrl, normalizeProxyUrl } from "@/lib/gateway/upstream-proxy";
import { validateUaRestrictionRules } from "@/lib/gateway/ua-restrictions";
import { toLocalDatetime, validateTimeRestrictions, normalizeTimeRestrictions } from "@/lib/gateway/channel-time";
import { disableExpiredChannels } from "@/lib/gateway/channel-expiry";
import { disableExpiredModels } from "@/lib/gateway/model-expiry";
import { stringifyCustomHeaders, stringifyHeaderMappings, validateCustomHeaders, validateHeaderMappings } from "@/lib/gateway/custom-headers";
import { stringifyRequestBodyOmit, validateRequestBodyOmit } from "@/lib/gateway/request-body-omit";
import { stringifyAutoSyncExcludes, validateAutoSyncExcludes } from "@/lib/gateway/channel-sync-exclude";
import { serializeRetryStatusCodes } from "@/lib/gateway/upstream-error";
import { isMaskedApiKey, looksLikeMaskedApiKey, maskApiKey, resolveSubmittedApiKey } from "@/lib/shared/redact";
import { readJsonBodyCapped } from "@/lib/core/request-body";
import { resolveChannelOwnerId } from "@/lib/services/channel-ownership";
import { validatePeriodCycles, serializePeriodCycleState, mergeDefinitionOntoState } from "@/lib/gateway/period-cycles";
import { validateMultiplierSchedules, normalizeMultiplierSchedules } from "@/lib/gateway/multiplier-schedule";
import { normalizeChannelQuotaMode, QUOTA_MODES } from "@/lib/gateway/quota-mode";

const proxyUrlSchema = z.string().max(1000).optional().refine(isValidProxyUrl);

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  base_url: z.string().url().optional(),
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
  // 参与上游模型定时同步；不传保持原值
  auto_sync_models: z.boolean().optional(),
  // 定时同步排除的上游模型 ID（支持 * 通配）；不传保持原值，传 [] 或 null 清空
  auto_sync_exclude: z.array(z.string()).max(50).nullable().optional(),
  ua_restrictions: z.string().max(20000).optional(),
  expires_at: z.string().max(32).nullable().optional(),
  time_restrictions: z.string().max(20000).optional(),
  custom_headers: z.record(z.string(), z.string()).nullable().optional(),
  header_mappings: z.array(z.object({ from: z.string(), to: z.string() })).nullable().optional(),
  request_body_omit: z.array(z.string()).nullable().optional(),
  group_name: z.string().max(64).nullable().optional(),
  retry_status_codes: z.array(z.number().int().min(400).max(599)).max(64).nullable().optional(),
  multiplier_schedules: z.unknown().optional(),
});

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await ensureAdminWeb(request);
  if ("error" in guard) return guard.error;

  const { id } = await context.params;
  const body = await readJsonBodyCapped(request);
  if (!body.ok) return jsonError("请求体过大", 413);
  const parsed = updateSchema.safeParse(body.data);
  if (!parsed.success) return jsonError("请求参数不正确", 400);

  if (parsed.data.ua_restrictions !== undefined && parsed.data.ua_restrictions.trim() !== "") {
    const validation = validateUaRestrictionRules(parsed.data.ua_restrictions);
    if (!validation.valid) return jsonError(validation.error, 400);
  }

  let timeRestrictions: string | null = null;
  if (parsed.data.time_restrictions !== undefined) {
    if (parsed.data.time_restrictions.trim() === "") {
      timeRestrictions = "";
    } else {
      const validation = validateTimeRestrictions(parsed.data.time_restrictions);
      if (!validation.valid) return jsonError(validation.error, 400);
      timeRestrictions = normalizeTimeRestrictions(validation.windows);
    }
  }

  const existing = await gatewayDb.queryOne("SELECT * FROM channels WHERE id = ? AND deleted_at IS NULL", [id]);
  if (!existing) return jsonError("渠道不存在", 404);

  // 字段缺席保持原值；显式传入（含空数组/null）按本次提交序列化，空数组即清空排除名单
  let autoSyncExclude: string | null = null;
  let autoSyncExcludeProvided = false;
  if (parsed.data.auto_sync_exclude !== undefined) {
    const validation = validateAutoSyncExcludes(parsed.data.auto_sync_exclude);
    if (!validation.ok) return jsonError(validation.error, 400);
    autoSyncExclude = stringifyAutoSyncExcludes(validation.patterns);
    autoSyncExcludeProvided = true;
  }

  // 字段缺席保持原值，传 [] 或 null 清空渠道分时倍率。
  // 先确认渠道存在再校验，避免对不存在的渠道返回参数错误。
  let channelMultiplierSchedules: string | null = null;
  let channelMultiplierSchedulesProvided = false;
  if (parsed.data.multiplier_schedules !== undefined) {
    const validation = validateMultiplierSchedules(parsed.data.multiplier_schedules);
    if (!validation.valid) return jsonError(validation.error, 400);
    channelMultiplierSchedules = modelGateFeatures.periodQuota
      ? normalizeMultiplierSchedules(validation.schedules) || null
      : null;
    channelMultiplierSchedulesProvided = true;
  }

  let periodCycles: string | null = null;
  let periodCyclesProvided = false;
  if (parsed.data.period_cycles !== undefined) {
    const validation = validatePeriodCycles(parsed.data.period_cycles);
    if (!validation.valid) return jsonError(validation.error, 400);
    // 精简版不落库周期档：该版本没有周期配额判定，存进去只会是一份永远不生效的数据。
    // 合并已有运行时状态，避免管理员改额度时把用户的已用量与重置锚点一并清空。
    const merged = mergeDefinitionOntoState(
      (existing as { period_cycles?: string | null }).period_cycles ?? null,
      validation.cycles ?? [],
    );
    periodCycles = modelGateFeatures.periodQuota ? serializePeriodCycleState(merged) || null : null;
    periodCyclesProvided = true;
  }

  let nextExpiresAt: string | null;
  if (parsed.data.expires_at === undefined) {
    nextExpiresAt = (existing as { expires_at?: string | null }).expires_at ?? null;
  } else {
    const expiresRaw = parsed.data.expires_at?.trim() ?? "";
    if (expiresRaw) {
      const t = new Date(expiresRaw.replace(" ", "T")).getTime();
      if (Number.isNaN(t)) return jsonError("过期时间格式不正确", 400);
      nextExpiresAt = toLocalDatetime(new Date(expiresRaw));
    } else {
      nextExpiresAt = null;
    }
  }
  const wasEnabled = (existing as { enabled: number }).enabled === 1;
  const nextProtocols = parsed.data.supported_protocols === undefined
    ? (existing as { supported_protocols: string }).supported_protocols
    : stringifySupportedProtocols(normalizeSupportedProtocols(parsed.data.supported_protocols));
  const nextProtocolList = parseSupportedProtocols(nextProtocols);
  const nextEnabled =
    parsed.data.enabled === undefined
      ? (existing as { enabled: number }).enabled
      : parsed.data.enabled
        ? 1
        : 0;

  const userId = guard.auth.user.id;
  const existingCreatedBy = (existing as { created_by?: number | null }).created_by ?? null;
  const ownerId = await resolveChannelOwnerId(existingCreatedBy);
  const existingPrivate = (existing as { api_key_private?: number | null }).api_key_private === 1 ? 1 : 0;
  const canManagePrivacy = ownerId === null || ownerId === userId;

  let nextPrivate = existingPrivate;
  // ownerId 用于判权限，落库的 created_by 默认保持原值：
  // 添加人失效不等于要抹掉归属，公共渠道更不该因此被清空 created_by
  let nextCreatedBy = existingCreatedBy;
  if (parsed.data.api_key_private !== undefined) {
    const desired = parsed.data.api_key_private ? 1 : 0;
    if (desired !== existingPrivate && canManagePrivacy) {
      nextPrivate = desired;
    }
  }
  // 只有「原本就是私有」的渠道无主时才由本次修改者接管：
  // 公共渠道即使添加人失效也保留原归属，否则列表里的添加人用户名会凭空消失
  if (existingPrivate === 1 && nextPrivate === 1 && ownerId === null) nextCreatedBy = userId;

  // 必须按落库后的 nextCreatedBy 判定：接管当场 ownerId 仍为 null，
  // 用它判定会把刚完成接管的修改者自己挡在地址修改之外（后端已解冻、接口仍冻结）
  const canManageKey = nextPrivate === 0 || nextCreatedBy === userId;

  // 「仅添加人可见」的渠道若允许他人改上游地址与代理，非添加人可把地址指向自己的服务器，
  // 再由渠道测试或真实流量取出密钥，从而使该开关失效，故这里一并收紧。
  if (!canManageKey) {
    const existingBaseUrl = (existing as { base_url?: string | null }).base_url ?? "";
    const existingProxyUrl = (existing as { proxy_url?: string | null }).proxy_url ?? "";
    const baseUrlChanged =
      parsed.data.base_url !== undefined && parsed.data.base_url !== existingBaseUrl;
    const proxyUrlChanged =
      parsed.data.proxy_url !== undefined && normalizeProxyUrl(parsed.data.proxy_url) !== existingProxyUrl;
    if (baseUrlChanged || proxyUrlChanged) {
      return jsonError("该渠道的 API Key 仅添加人可见，仅添加人可修改上游地址与代理", 403);
    }
  }

  if (nextEnabled === 1) {
    const placeholders = nextProtocolList.map(() => "?").join(", ");
    const incompatibleModel = await gatewayDb
      .queryOne<{ id: number }>(
        `SELECT id
         FROM models
         WHERE channel_id = ? AND deleted_at IS NULL AND enabled = 1 AND upstream_protocol NOT IN (${placeholders})
         LIMIT 1`,
        [id, ...nextProtocolList],
      );
    if (incompatibleModel) {
      return jsonError("该渠道下存在使用未被保留协议的启用模型", 400);
    }
  }

  const customHeadersResult = validateCustomHeaders(parsed.data.custom_headers);
  if (!customHeadersResult.ok) return jsonError(customHeadersResult.error, 400);
  const requestBodyOmitResult = validateRequestBodyOmit(parsed.data.request_body_omit);
  if (!requestBodyOmitResult.ok) return jsonError(requestBodyOmitResult.error, 400);
  const headerMappingsResult = validateHeaderMappings(parsed.data.header_mappings);
  if (!headerMappingsResult.ok) return jsonError(headerMappingsResult.error, 400);

  const merged = {
    ...existing,
    ...parsed.data,
    supported_protocols:
      parsed.data.supported_protocols === undefined
        ? (existing as { supported_protocols: string }).supported_protocols
        : nextProtocols,
    user_agent:
      parsed.data.user_agent === undefined
        ? (existing as { user_agent?: string | null }).user_agent ?? ""
        : parsed.data.user_agent.trim(),
    proxy_url:
      parsed.data.proxy_url === undefined
        ? (existing as { proxy_url?: string | null }).proxy_url ?? ""
        : normalizeProxyUrl(parsed.data.proxy_url),
    ua_restrictions:
      parsed.data.ua_restrictions === undefined
        ? (existing as { ua_restrictions?: string | null }).ua_restrictions ?? ""
        : parsed.data.ua_restrictions.trim(),
    // 字段缺席保持原值，传 {} 或 null 整份清空（与其它可清空字段一致）
    custom_headers:
      parsed.data.custom_headers === undefined
        ? (existing as { custom_headers?: string | null }).custom_headers ?? ""
        : stringifyCustomHeaders(customHeadersResult.headers),
    request_body_omit:
      parsed.data.request_body_omit === undefined
        ? (existing as { request_body_omit?: string | null }).request_body_omit ?? ""
        : stringifyRequestBodyOmit(requestBodyOmitResult.fields),
    // 字段缺席保持原值，传 [] 或 null 整份清空
    header_mappings:
      parsed.data.header_mappings === undefined
        ? (existing as { header_mappings?: string | null }).header_mappings ?? ""
        : stringifyHeaderMappings(headerMappingsResult.mappings),
    expires_at: nextExpiresAt,
    // 字段缺席保持原值，传 null 或空串清空
    group_name:
      parsed.data.group_name === undefined
        ? (existing as { group_name?: string | null }).group_name ?? ""
        : (parsed.data.group_name ?? "").trim(),
    retry_status_codes:
      parsed.data.retry_status_codes === undefined
        ? (existing as { retry_status_codes?: string | null }).retry_status_codes ?? null
        : serializeRetryStatusCodes(parsed.data.retry_status_codes),
    multiplier_schedules: channelMultiplierSchedulesProvided
      ? channelMultiplierSchedules
      : (existing as { multiplier_schedules?: string | null }).multiplier_schedules ?? null,
    time_restrictions:
      timeRestrictions === null
        ? (existing as { time_restrictions?: string | null }).time_restrictions ?? ""
        : timeRestrictions,
    // 字段缺席保持原值；显式传入（含空数组）按本次提交序列化，空数组即清空
    period_cycles: periodCyclesProvided
      ? periodCycles
      : (existing as { period_cycles?: string | null }).period_cycles ?? null,
    // 字段缺席保持原值；历史数据缺列或脏值按「双重限制」处理，与建表默认值一致
    quota_mode:
      parsed.data.quota_mode ?? normalizeChannelQuotaMode((existing as { quota_mode?: string | null }).quota_mode),
    // 字段缺席保持原值；历史数据缺列按「不参与定时同步」处理
    auto_sync_models:
      parsed.data.auto_sync_models === undefined
        ? (existing as { auto_sync_models?: number | null }).auto_sync_models === 1 ? 1 : 0
        : parsed.data.auto_sync_models
          ? 1
          : 0,
    auto_sync_exclude: autoSyncExcludeProvided
      ? autoSyncExclude
      : (existing as { auto_sync_exclude?: string | null }).auto_sync_exclude ?? null,
    enabled: nextEnabled,
  };

  const existingApiKey = (existing as { api_key?: string | null }).api_key ?? null;
  if (parsed.data.api_key !== undefined) {
    const submitted = parsed.data.api_key;
    // 脱敏守卫只作用于有权修改密钥的调用方：非添加人提交的 api_key 一律按
    // 「忽略并保留原值」处理，不应因提交了畸形值而拿到与既有契约不符的 400
    if (canManageKey && looksLikeMaskedApiKey(submitted) && !isMaskedApiKey(submitted, existingApiKey)) {
      return jsonError("API Key 不能是脱敏展示值，请填写真实密钥或留空表示不修改", 400);
    }
    (merged as { api_key?: string | null }).api_key = canManageKey
      ? resolveSubmittedApiKey(submitted, existingApiKey, { clearOnEmpty: true })
      : existingApiKey;
  }

  await gatewayDb.transaction(async (tx) => {
    await tx
      .execute(
        `UPDATE channels
         SET name = ?, base_url = ?, api_key = ?, supported_protocols = ?, user_agent = ?, proxy_url = ?, enabled = ?, weight = ?, max_concurrency = ?, timeout = ?,
             quota_mode = ?, quota_tokens = ?, quota_requests = ?, period_cycles = ?, force_include_usage = ?, ua_restrictions = ?, expires_at = ?, time_restrictions = ?, custom_headers = ?, request_body_omit = ?, group_name = ?, retry_status_codes = ?, header_mappings = ?, multiplier_schedules = ?, api_key_private = ?, created_by = ?, auto_sync_models = ?, auto_sync_exclude = ?
         WHERE id = ?`,
        [
          (merged as { name: string }).name,
          (merged as { base_url: string }).base_url,
          (merged as { api_key: string | null }).api_key,
          (merged as { supported_protocols: string }).supported_protocols,
          (merged as { user_agent: string }).user_agent,
          (merged as { proxy_url: string }).proxy_url,
          (merged as { enabled: number }).enabled,
          (merged as { weight: number }).weight,
          (merged as { max_concurrency: number }).max_concurrency,
          (merged as { timeout: number }).timeout,
          (merged as { quota_mode: string }).quota_mode,
          (merged as { quota_tokens: number | null }).quota_tokens ?? null,
          (merged as { quota_requests: number | null }).quota_requests ?? null,
          (merged as { period_cycles: string | null }).period_cycles,
          parsed.data.force_include_usage === undefined
            ? (existing as { force_include_usage: number }).force_include_usage
            : parsed.data.force_include_usage
              ? 1
              : 0,
          (merged as { ua_restrictions: string }).ua_restrictions,
          (merged as { expires_at: string | null }).expires_at ?? null,
          (merged as { time_restrictions: string }).time_restrictions,
          (merged as { custom_headers: string }).custom_headers,
          (merged as { request_body_omit: string }).request_body_omit,
          (merged as { group_name: string }).group_name || null,
          (merged as { retry_status_codes: string | null }).retry_status_codes ?? null,
          (merged as { header_mappings: string }).header_mappings || null,
          (merged as { multiplier_schedules: string | null }).multiplier_schedules ?? null,
          nextPrivate,
          nextCreatedBy,
          (merged as { auto_sync_models: number }).auto_sync_models,
          (merged as { auto_sync_exclude: string | null }).auto_sync_exclude ?? null,
          id,
        ],
      );

    if (nextEnabled === 0) {
      await tx
        .execute("UPDATE models SET enabled = 0 WHERE channel_id = ? AND deleted_at IS NULL", [id]);
    } else if (!wasEnabled) {
      const placeholders = nextProtocolList.map(() => "?").join(", ");
      await tx
        .execute(
          `UPDATE models SET enabled = 1 WHERE channel_id = ? AND deleted_at IS NULL AND upstream_protocol IN (${placeholders})`,
          [id, ...nextProtocolList],
        );
    }

    await disableExpiredChannels(tx);
    await disableExpiredModels(tx);
  });

  const row = await gatewayDb.queryOne("SELECT * FROM channels WHERE id = ? AND deleted_at IS NULL", [id]);
  const updatedRow = row as { created_by?: number | null; api_key?: string | null; api_key_private?: number | null } | undefined;
  // 与本次写入判定同一口径：添加人失效的渠道视为无主，不能对调用方报成「他人私有」
  const updatedOwnerId = await resolveChannelOwnerId(updatedRow?.created_by ?? null);
  const updatedIsOwner = updatedOwnerId !== null && updatedOwnerId === userId;
  const canViewUpdated = updatedRow?.api_key_private !== 1 || updatedOwnerId === null || updatedIsOwner;
  const canManageUpdated = updatedOwnerId === null || updatedIsOwner;
  return jsonOk({
    data: updatedRow
      ? {
          ...updatedRow,
          api_key: canViewUpdated ? maskApiKey(updatedRow.api_key) : null,
          can_view_api_key: canViewUpdated,
          can_manage_api_key_privacy: canManageUpdated,
        }
      : row,
    message:
      nextEnabled === 0
        ? "渠道已禁用，关联模型已同步禁用。"
        : !wasEnabled
          ? "渠道已启用，关联模型已同步启用。"
          : "渠道更新成功。",
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await ensureAdminWeb(request);
  if ("error" in guard) return guard.error;

  const { id } = await context.params;
  await gatewayDb.transaction(async (tx) => {
    await tx.execute("UPDATE models SET enabled = 0, deleted_at = CURRENT_TIMESTAMP WHERE channel_id = ? AND deleted_at IS NULL", [id]);
    await tx.execute("UPDATE channels SET enabled = 0, deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL", [id]);
    await disableExpiredChannels(tx);
    await disableExpiredModels(tx);
  });
  return jsonOk({ ok: true, message: "渠道删除成功。" });
}
