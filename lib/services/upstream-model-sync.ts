import { gatewayDb } from "@/lib/core/db";
import { getGatewaySettings } from "@/lib/core/settings";
import { fetchUpstreamModelIds } from "@/lib/gateway/upstream-model-list";
import { parseCustomHeaders } from "@/lib/gateway/custom-headers";
import { parseSupportedProtocols, stringifySupportedProtocols } from "@/lib/gateway/protocols";
import { disableExpiredModels } from "@/lib/gateway/model-expiry";
import { syncAutoWhitelistAliases } from "@/lib/services/model-whitelist-sync";
import { softDeleteModels } from "@/lib/services/soft-delete-service";
import { diffChannelModels, diffMissingModels, type StaleModel } from "@/lib/services/model-cleanup";
import { createSerialQueue } from "@/lib/shared/async-queue";
import { isAutoSyncExcluded, parseAutoSyncExcludesResult } from "@/lib/gateway/channel-sync-exclude";

export type SyncableChannelRow = {
  id: number;
  name: string;
  base_url: string;
  api_key: string | null;
  user_agent: string | null;
  proxy_url: string | null;
  custom_headers: string | null;
  supported_protocols: string;
  enabled: number;
  auto_sync_exclude: string | null;
};

export const SYNCABLE_CHANNEL_COLUMNS = "id, name, base_url, api_key, user_agent, proxy_url, custom_headers, supported_protocols, enabled, auto_sync_exclude";

// 批量同步与定时任务共用的渠道加载：onlyEnabled 只取启用渠道；autoSyncOnly 只取参与定时同步的渠道；
// 指定 ids 时按 ids 精确加载（含禁用渠道）
export async function loadSyncableChannels(
  options: { channelIds?: number[]; onlyEnabled?: boolean; autoSyncOnly?: boolean } = {},
): Promise<SyncableChannelRow[]> {
  const conditions = ["deleted_at IS NULL"];
  const params: number[] = [];
  if (options.onlyEnabled) conditions.push("enabled = 1");
  if (options.autoSyncOnly) conditions.push("auto_sync_models = 1");
  if (options.channelIds) {
    // 显式空数组表示「一个渠道都不选」，不能落回「未指定 = 全部」
    if (options.channelIds.length === 0) return [];
    conditions.push(`id IN (${options.channelIds.map(() => "?").join(", ")})`);
    params.push(...options.channelIds);
  }
  return gatewayDb.query<SyncableChannelRow>(
    `SELECT ${SYNCABLE_CHANNEL_COLUMNS} FROM channels WHERE ${conditions.join(" AND ")} ORDER BY id`,
    params,
  );
}

// 缺失模型概览，供预览接口返回
export type MissingModelsPreview = {
  channel_id: number;
  channel_name: string;
  upstream_count: number;
  local_count: number;
  // 已排除 auto_sync_exclude 命中项后的缺失列表
  missing: string[];
  // 因排除名单被过滤掉的缺失项数量（missing 为前扣除）
  excluded_count: number;
  // 上游已不存在、可自动删除的本地模型（已剔除通配兜底与排除名单命中项）
  stale: StaleModel[];
};

// 同步执行结果：models 为新创建的模型行
export type SyncModelsResult = {
  created: number;
  whitelisted_aliases: number;
  whitelisted_groups: number;
  models: unknown[];
};

// 自动清理结果：deleted 为软删除的模型数，aliasesCleaned 为从白名单移除的别名数
export type PruneModelsResult = {
  deleted: number;
  aliases_cleaned: number;
};

const NO_CREATED: { ids: number[]; whitelist: { aliases: string[]; groups: number } } = {
  ids: [],
  whitelist: { aliases: [], groups: 0 },
};

// 同一渠道的两次并发同步会读同一份旧快照后各自插入，产生重复映射；建库动作入队串行，
// 后一次在队列内重新读取本地模型即可看到前一次的结果。全局共享一条队列，
// 批量同步与单渠道同步、定时触发之间也互斥。
const enqueueCreate = createSerialQueue();

// 拉取上游并对比本地，返回缺失项概览；不写库。
// 渠道的自动同步排除名单在本层统一过滤：定时任务、单渠道同步、批量接口与「立即同步一次」
// 都走这里，避免各入口行为不一致；排除名单损坏时按错误返回（fail-closed），不静默建模型。
export async function previewMissingModels(
  channel: SyncableChannelRow,
): Promise<MissingModelsPreview & { error?: string; error_status?: number }> {
  const excludeConfig = parseAutoSyncExcludesResult(channel.auto_sync_exclude);
  if (excludeConfig.dirty) {
    return {
      channel_id: channel.id,
      channel_name: channel.name,
      upstream_count: 0,
      local_count: 0,
      missing: [],
      excluded_count: 0,
      stale: [],
      error: "渠道的自动同步排除名单无法解析，请先修正或清空该字段",
      error_status: 400,
    };
  }

  const upstream = await fetchUpstreamModelIds({
    baseUrl: channel.base_url,
    apiKey: channel.api_key,
    userAgent: channel.user_agent,
    proxyUrl: channel.proxy_url,
    customHeaders: parseCustomHeaders(channel.custom_headers),
  });
  if (!upstream.ok) return { channel_id: channel.id, channel_name: channel.name, upstream_count: 0, local_count: 0, missing: [], excluded_count: 0, stale: [], error: upstream.message };

  // 上游返回 `*` 时忽略整条：它对应网关的通配兜底模型，自动创建等于放开任意模型选路，
  // 且留在缺失项里会让每轮同步都判定「有缺失」却永远建不出来
  const upstreamIds = upstream.ids.filter((id) => id.trim() !== "*");
  const localModels = await gatewayDb.query<{ id: number; alias: string; real_model: string; enabled: number }>(
    "SELECT id, alias, real_model, enabled FROM models WHERE channel_id = ? AND deleted_at IS NULL",
    [channel.id],
  );
  const missingBeforeExclude = diffMissingModels(localModels, upstreamIds);
  const missing = missingBeforeExclude.filter((id) => !isAutoSyncExcluded(id, excludeConfig.patterns));
  // 清理侧与创建侧共用同一份上游列表：diffChannelModels 已跳过通配兜底模型，
  // 这里再把排除名单命中的本地模型剔掉——排除名单对「创建」和「删除」同时生效，
  // 管理员手动维护的模型不会被自动清理带走。
  const stale = diffChannelModels(localModels, upstreamIds).stale
    .filter((model) => !isAutoSyncExcluded(model.real_model, excludeConfig.patterns)
      && !isAutoSyncExcluded(model.alias, excludeConfig.patterns));
  return {
    channel_id: channel.id,
    channel_name: channel.name,
    upstream_count: upstreamIds.length,
    local_count: localModels.length,
    missing,
    excluded_count: missingBeforeExclude.length - missing.length,
    stale,
  };
}

// 把 ids 限定内的缺失模型批量创建并触发自动白名单。
// requestedIds 只允许包含缺失项；空数组的「未指定 = 全部」语义校验归调用方。
// loadModels=false 时跳过回查新模型行，供只关心数量的批量与定时调用方使用。
// 返回 null 表示队列内重算后已无可创建模型（缺失项被并发同步补齐）。
export async function executeMissingModelSync(
  channel: SyncableChannelRow,
  missing: string[],
  options: { requestedIds?: string[]; isPublicOverride?: boolean; loadModels?: boolean },
): Promise<SyncModelsResult | null> {
  const requested = options.requestedIds && options.requestedIds.length > 0
    ? new Set(options.requestedIds.map((value) => value.trim().toLowerCase()))
    : null;
  const allowed = new Set(missing.map((value) => value.trim().toLowerCase()));
  if (requested) {
    for (const key of requested) {
      if (!allowed.has(key)) throw new Error(`模型 ${key} 不在缺失项内`);
    }
  }

  const isPublic = options.isPublicOverride ?? (await getGatewaySettings()).default_model_is_public === 1;
  const channelProtocols = parseSupportedProtocols(channel.supported_protocols);
  // 自动同步不复制渠道的全部协议：单协议才能保证模型不会凭空支持 embeddings/images 等透传协议。
  // 渠道支持 chat_completions 时固定用它（客户端的其它 chat 类协议可经网关转换到该上游协议），
  // 否则退回渠道列表第一个。
  const upstreamProtocol = channelProtocols.includes("chat_completions")
    ? "chat_completions"
    : channelProtocols[0] ?? "chat_completions";
  const supportedProtocolsJson = stringifySupportedProtocols([upstreamProtocol]);
  const modelEnabled = channel.enabled === 1 ? 1 : 0;

  const created = await enqueueCreate(async () => {
    // 队列内基于本次缺失项重算本地侧（不再重新拉上游）；并发同步（重复点击、定时与手动撞车）
    // 后来者在队列内能看到前者已落库的行并跳过，重复防护依然成立
    const current = await gatewayDb.query<{ alias: string; real_model: string }>(
      "SELECT alias, real_model FROM models WHERE channel_id = ? AND deleted_at IS NULL",
      [channel.id],
    );
    const toCreate = diffMissingModels(current, missing)
      .map((value) => value.trim())
      // 上游返回的通配别名 `*` 会变成网关的兜底模型，自动创建等于放开任意模型选路；
      // 需要兜底模型时由管理员在模型管理里显式创建
      .filter((value) => value !== "*")
      .filter((value) => !requested || requested.has(value.toLowerCase()));
    if (toCreate.length === 0) return NO_CREATED;

    // 模型创建走事务；白名单写入必须留在事务外、走 model-whitelist-sync 自己的串行队列：
    // 渠道创建与单模型创建同样通过该队列写同一批组白名单，绕过队列会让「读组白名单-追加-回写」
    // 与它们交错，后写覆盖前写。两者都在本文件的创建队列内，顺序稳定。
    const createdIds = await gatewayDb.transaction(async (tx) => {
      const ids: number[] = [];
      for (const realModel of toCreate) {
        const res = await tx.execute(
          `INSERT INTO models (alias, real_model, channel_id, upstream_protocol, supported_protocols, copilot_compatibility, supports_vision, is_public, enabled, weight, token_multiplier, request_multiplier, max_concurrency, quota_mode)
           VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 1, 1, 1, 0, 'follow_group')`,
          [realModel, realModel, channel.id, upstreamProtocol, supportedProtocolsJson, isPublic ? 1 : 0, modelEnabled],
        );
        ids.push(Number(res.lastInsertRowid));
      }
      await disableExpiredModels(tx);
      return ids;
    });

    // 自动白名单只补「非公开」的别名；公开模型不受白名单限制，内部已按 is_public 过滤
    const whitelist = await syncAutoWhitelistAliases(toCreate);
    return { ids: createdIds, whitelist };
  });

  if (created.ids.length === 0) return null;

  const models = options.loadModels === false
    ? []
    : await gatewayDb.query(
      `SELECT * FROM models WHERE id IN (${created.ids.map(() => "?").join(", ")}) AND deleted_at IS NULL`,
      created.ids,
    );
  return {
    created: created.ids.length,
    whitelisted_aliases: created.whitelist.aliases.length,
    whitelisted_groups: created.whitelist.groups,
    models,
  };
}

// 软删除上游已不存在的模型。候选来自 previewMissingModels 的 stale（已剔除通配与排除名单），
// 这里再按渠道 + 未删除复核一次 id，避免预览与删除之间模型被改动导致误删。
// 复用 softDeleteModels：它会在别名已无其它启用实例时同步从用户组/用户白名单移除。
export async function executeStaleModelPrune(
  channel: SyncableChannelRow,
  stale: StaleModel[],
): Promise<PruneModelsResult> {
  const ids = [...new Set(stale.map((model) => model.id))];
  if (ids.length === 0) return { deleted: 0, aliases_cleaned: 0 };

  const placeholders = ids.map(() => "?").join(", ");
  const owned = await gatewayDb.query<{ id: number }>(
    `SELECT id FROM models WHERE channel_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`,
    [channel.id, ...ids],
  );
  if (owned.length === 0) return { deleted: 0, aliases_cleaned: 0 };

  const result = await softDeleteModels(owned.map((row) => row.id));
  return { deleted: result.deleted, aliases_cleaned: result.aliasesCleaned };
}
