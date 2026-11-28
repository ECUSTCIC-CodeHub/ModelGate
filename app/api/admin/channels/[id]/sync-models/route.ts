export const dynamic = "force-dynamic";

import { z } from "zod";
import { gatewayDb } from "@/lib/core/db";
import { ensureAdminWeb } from "@/lib/auth/guards";
import { jsonError, jsonOk } from "@/lib/core/http";
import { readJsonBodyCapped } from "@/lib/core/request-body";
import { getGatewaySettings } from "@/lib/core/settings";
import { fetchUpstreamModelIds } from "@/lib/gateway/upstream-model-list";
import { parseCustomHeaders } from "@/lib/gateway/custom-headers";
import { parseSupportedProtocols, stringifySupportedProtocols } from "@/lib/gateway/protocols";
import { disableExpiredModels } from "@/lib/gateway/model-expiry";
import { syncAutoWhitelistAliases } from "@/lib/services/model-whitelist-sync";
import { diffMissingModels } from "@/lib/services/model-cleanup";
import { createSerialQueue } from "@/lib/shared/async-queue";

const bodySchema = z.object({
  dry_run: z.boolean().optional().default(true),
  // dry_run=false 时可显式指定要创建的模型 ID；缺省表示创建全部缺失项
  ids: z.array(z.string().min(1)).max(2000).optional(),
  // 覆盖新建模型的可见性；缺省沿用系统设置 default_model_is_public
  is_public: z.boolean().optional(),
});

type ChannelRow = {
  id: number;
  name: string;
  base_url: string;
  api_key: string | null;
  user_agent: string | null;
  proxy_url: string | null;
  custom_headers: string | null;
  supported_protocols: string;
  enabled: number;
};

function normalizeModelName(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

// 同一渠道的两次并发同步会读同一份旧快照后各自插入，产生重复映射；建库动作入队串行，
// 后一次在队列内重新读取本地模型即可看到前一次的结果。
const enqueueCreate = createSerialQueue();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await ensureAdminWeb(request);
  if ("error" in guard) return guard.error;

  const { id } = await context.params;
  const channel = await gatewayDb.queryOne<ChannelRow>(
    "SELECT id, name, base_url, api_key, user_agent, proxy_url, custom_headers, supported_protocols, enabled FROM channels WHERE id = ? AND deleted_at IS NULL",
    [id],
  );
  if (!channel) return jsonError("渠道不存在", 404);

  const body = await readJsonBodyCapped(request);
  if (!body.ok) return jsonError("请求体过大", 413);
  const parsed = bodySchema.safeParse(body.data ?? {});
  if (!parsed.success) return jsonError("请求参数不正确", 400);
  // 显式传空数组表示「一个都不建」，不能落回「未指定 = 全部」的语义
  if (!parsed.data.dry_run && parsed.data.ids !== undefined && parsed.data.ids.length === 0) {
    return jsonError("请选择要同步的模型", 400);
  }

  const upstream = await fetchUpstreamModelIds({
    baseUrl: channel.base_url,
    apiKey: channel.api_key,
    userAgent: channel.user_agent,
    proxyUrl: channel.proxy_url,
    customHeaders: parseCustomHeaders(channel.custom_headers),
  });
  if (!upstream.ok) return jsonError(upstream.message, 502);

  const localModels = await gatewayDb.query<{ alias: string; real_model: string }>(
    "SELECT alias, real_model FROM models WHERE channel_id = ? AND deleted_at IS NULL",
    [id],
  );
  const missing = diffMissingModels(localModels, upstream.ids);

  if (parsed.data.dry_run) {
    return jsonOk({
      message:
        missing.length > 0
          ? `上游发现 ${missing.length} 个本地尚未创建的模型。`
          : "上游模型均已在本地创建，无需同步。",
      data: {
        channel_id: channel.id,
        channel_name: channel.name,
        upstream_count: upstream.ids.length,
        local_count: localModels.length,
        missing,
      },
    });
  }

  const settings = await getGatewaySettings();
  const isPublic = parsed.data.is_public ?? settings.default_model_is_public === 1;
  const channelProtocols = parseSupportedProtocols(channel.supported_protocols);
  const upstreamProtocol = channelProtocols[0] ?? "chat_completions";
  const supportedProtocolsJson = stringifySupportedProtocols(channelProtocols);
  const modelEnabled = channel.enabled === 1 ? 1 : 0;
  // 显式指定 ids 时只允许创建「确认属于缺失项」的模型，避免误传创建重复/无效映射；
  // 空数组已在上方拒绝，这里的 null 只表示「未指定，全部缺失项」
  const requested = parsed.data.ids && parsed.data.ids.length > 0
    ? new Set(parsed.data.ids.map((value) => normalizeModelName(value)))
    : null;

  // 创建前在队列内重新读一次本地模型：上游列表是队列外先取的，同一渠道两次并发
  // 同步（例如重复点击）若各自沿用旧快照会插入重复映射。队列串行后第二次会看到
  // 第一次已落库的行，这里重算即可跳过。
  const created = await enqueueCreate(async () => {
    const current = await gatewayDb.query<{ alias: string; real_model: string }>(
      "SELECT alias, real_model FROM models WHERE channel_id = ? AND deleted_at IS NULL",
      [id],
    );
    const toCreate = diffMissingModels(current, upstream.ids)
      .filter((value) => !requested || requested.has(normalizeModelName(value)));
    if (toCreate.length === 0) return { ids: [] as number[], whitelist: { aliases: [] as string[], groups: 0 } };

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

  if (created.ids.length === 0) return jsonError("没有可同步的模型", 400);

  const models = await gatewayDb.query(
    `SELECT * FROM models WHERE id IN (${created.ids.map(() => "?").join(", ")}) AND deleted_at IS NULL`,
    created.ids,
  );

  return jsonOk({
    message:
      created.whitelist.groups > 0
        ? `已同步创建 ${created.ids.length} 个模型，并写入 ${created.whitelist.groups} 个用户组的模型白名单。`
        : `已同步创建 ${created.ids.length} 个模型。`,
    data: {
      created: created.ids.length,
      whitelisted_aliases: created.whitelist.aliases.length,
      whitelisted_groups: created.whitelist.groups,
      models,
    },
  });
}
