export const dynamic = "force-dynamic";

import { z } from "zod";
import { gatewayDb } from "@/lib/core/db";
import { modelGateFeatures } from "@/lib/core/features";
import { ensureAdmin, ensureAdminWeb } from "@/lib/auth/guards";
import { jsonError, jsonOk } from "@/lib/core/http";
import { readJsonBodyCapped } from "@/lib/core/request-body";
import { GATEWAY_PROTOCOLS, normalizeSupportedProtocols, parseSupportedProtocols, stringifySupportedProtocols, supportsProtocol } from "@/lib/gateway/protocols";
import { validateUaRestrictionRules } from "@/lib/gateway/ua-restrictions";
import { toLocalDatetime } from "@/lib/gateway/channel-time";
import { disableExpiredModels } from "@/lib/gateway/model-expiry";
import { MODEL_SYSTEM_PROMPT_MAX_LENGTH } from "@/lib/gateway/model-system-prompt";
import { serializeRetryStatusCodes } from "@/lib/gateway/upstream-error";
import { validatePeriodCycles, serializePeriodCycles } from "@/lib/gateway/period-cycles";
import { validateMultiplierSchedules, normalizeMultiplierSchedules } from "@/lib/gateway/multiplier-schedule";
import { syncAutoWhitelistAliases } from "@/lib/services/model-whitelist-sync";

const QUOTA_MODES = ["follow_group", "bypass_group", "independent", "dual"] as const;

const createSchema = z.object({
  alias: z.string().min(1),
  real_model: z.string().min(1),
  channel_id: z.number().int().positive(),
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
  quota_mode: z.enum(QUOTA_MODES).optional(),
  quota_tokens: z.number().int().min(0).nullable().optional(),
  quota_requests: z.number().int().min(0).nullable().optional(),
  period_cycles: z.unknown().optional(),
  multiplier_schedules: z.unknown().optional(),
  ua_restrictions: z.string().max(20000).optional(),
  system_prompt: z.string().max(MODEL_SYSTEM_PROMPT_MAX_LENGTH).nullable().optional(),
  expires_at: z.string().max(32).nullable().optional(),
  retry_status_codes: z.array(z.number().int().min(400).max(599)).max(64).nullable().optional(),
});

export async function GET(request: Request) {
  const guard = await ensureAdmin(request);
  if ("error" in guard) return guard.error;

  const rows = await gatewayDb
    .query(
      `SELECT m.*, c.name AS channel_name
       FROM models m
       JOIN channels c ON c.id = m.channel_id
       WHERE m.deleted_at IS NULL
       ORDER BY m.id DESC`,
    );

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

  const channel = await gatewayDb
    .queryOne<{ id: number; supported_protocols: string; enabled: number }>("SELECT id, supported_protocols, enabled FROM channels WHERE id = ? AND deleted_at IS NULL", [parsed.data.channel_id]);
  if (!channel) return jsonError("渠道不存在", 404);
  const upstreamProtocol = parsed.data.upstream_protocol ?? parseSupportedProtocols(channel.supported_protocols)[0] ?? "chat_completions";
  if (!supportsProtocol(channel.supported_protocols, upstreamProtocol)) {
    return jsonError("所选渠道不支持该上游协议", 400);
  }
  const channelProtocols = parseSupportedProtocols(channel.supported_protocols);
  const modelProtocols = normalizeSupportedProtocols(parsed.data.supported_protocols);
  const validModelProtocols = modelProtocols.filter((p) => channelProtocols.includes(p));
  if (validModelProtocols.length === 0) {
    return jsonError("至少需要一个渠道支持的可用协议", 400);
  }
  if (!validModelProtocols.includes(upstreamProtocol)) {
    return jsonError("默认上游协议必须在可用协议中", 400);
  }
  const supportedProtocolsJson = stringifySupportedProtocols(validModelProtocols);
  const modelEnabled = parsed.data.enabled === false ? 0 : 1;
  if (modelEnabled === 1 && channel.enabled !== 1) {
    return jsonError("禁用渠道下不能启用模型", 400);
  }

  let expiresAt: string | null = null;
  const expiresRaw = parsed.data.expires_at?.trim() ?? "";
  if (expiresRaw) {
    const t = new Date(expiresRaw.replace(" ", "T")).getTime();
    if (Number.isNaN(t)) return jsonError("过期时间格式不正确", 400);
    expiresAt = toLocalDatetime(new Date(expiresRaw));
  }

  const periodCyclesResult = validatePeriodCycles(parsed.data.period_cycles);
  if (!periodCyclesResult.valid) return jsonError(periodCyclesResult.error, 400);
  // 精简版不落库周期档与分时倍率：这两个特性都不参与精简版的判定，
  // 存进去只会是一份永远不生效的数据。
  const periodCycles = modelGateFeatures.periodQuota
    ? serializePeriodCycles(periodCyclesResult.cycles ?? []) || null
    : null;

  const multiplierSchedulesResult = validateMultiplierSchedules(parsed.data.multiplier_schedules);
  if (!multiplierSchedulesResult.valid) return jsonError(multiplierSchedulesResult.error, 400);
  const multiplierSchedules = modelGateFeatures.periodQuota
    ? normalizeMultiplierSchedules(multiplierSchedulesResult.schedules) || null
    : null;

  const result = await gatewayDb.transaction(async (tx) => {
    const res = await tx
      .execute(
        `INSERT INTO models (alias, real_model, channel_id, upstream_protocol, supported_protocols, copilot_compatibility, supports_vision, is_public, enabled, weight, token_multiplier, request_multiplier, max_concurrency, quota_mode, quota_tokens, quota_requests, period_cycles, multiplier_schedules, ua_restrictions, expires_at, system_prompt, retry_status_codes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          parsed.data.alias,
          parsed.data.real_model,
          parsed.data.channel_id,
          upstreamProtocol,
          supportedProtocolsJson,
          parsed.data.copilot_compatibility === true ? 1 : 0,
          parsed.data.supports_vision === true ? 1 : 0,
          parsed.data.is_public === false ? 0 : 1,
          modelEnabled,
          parsed.data.weight ?? 1,
          parsed.data.token_multiplier ?? 1,
          parsed.data.request_multiplier ?? 1,
          parsed.data.max_concurrency ?? 0,
          parsed.data.quota_mode ?? "follow_group",
          parsed.data.quota_tokens ?? null,
          parsed.data.quota_requests ?? null,
          periodCycles,
          multiplierSchedules,
          parsed.data.ua_restrictions?.trim() ?? "",
          expiresAt,
          parsed.data.system_prompt?.trim() || null,
          serializeRetryStatusCodes(parsed.data.retry_status_codes),
        ],
      );
    await disableExpiredModels(tx);
    return res;
  });

  const row = await gatewayDb.queryOne("SELECT * FROM models WHERE id = ? AND deleted_at IS NULL", [result.lastInsertRowid]);

  // 非公开模型创建后，若有用户组开启「自动接收新模型」，把该别名补进其白名单。
  // 公开模型不受白名单限制，无需写库。
  if (parsed.data.is_public === false) {
    await syncAutoWhitelistAliases([parsed.data.alias]);
  }

  return jsonOk({ message: "模型创建成功。", data: row }, 201);
}
