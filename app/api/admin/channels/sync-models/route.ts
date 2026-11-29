export const dynamic = "force-dynamic";

import { z } from "zod";
import { ensureAdminWeb } from "@/lib/auth/guards";
import { jsonError, jsonOk } from "@/lib/core/http";
import { readJsonBodyCapped } from "@/lib/core/request-body";
import { previewMissingModels, executeMissingModelSync, executeStaleModelPrune, loadSyncableChannels } from "@/lib/services/upstream-model-sync";

const bodySchema = z.object({
  dry_run: z.boolean().optional().default(true),
  // 限定渠道；缺省表示全部启用渠道。显式空数组按参数不正确处理（一个渠道都没选）
  channel_ids: z.array(z.number().int().positive()).max(500).optional(),
  // 只同步渠道中开启「参与定时同步」（auto_sync_models=1）的启用渠道；与 channel_ids 互斥
  designated_only: z.boolean().optional(),
  // 覆盖新建模型的可见性；缺省沿用系统设置 default_model_is_public
  is_public: z.boolean().optional(),
});

type ChannelSyncResult = {
  channel_id: number;
  channel_name: string;
  ok: boolean;
  message: string;
  upstream_count?: number;
  local_count?: number;
  missing?: string[];
  excluded_count?: number;
  created?: number;
  deleted?: number;
  whitelisted_groups?: number;
};

// 渠道级失败不中断整体：预览 502 / 执行异常都记为该渠道的错误项
export async function POST(request: Request) {
  const guard = await ensureAdminWeb(request);
  if ("error" in guard) return guard.error;

  const body = await readJsonBodyCapped(request);
  if (!body.ok) return jsonError("请求体过大", 413);
  const parsed = bodySchema.safeParse(body.data ?? {});
  if (!parsed.success) return jsonError("请求参数不正确", 400);
  if (parsed.data.channel_ids && parsed.data.channel_ids.length === 0) {
    return jsonError("请选择要同步的渠道", 400);
  }
  if (parsed.data.designated_only && parsed.data.channel_ids && parsed.data.channel_ids.length > 0) {
    return jsonError("不能同时指定 channel_ids 与 designated_only", 400);
  }

  const channels = parsed.data.designated_only
    ? await loadSyncableChannels({ onlyEnabled: true, autoSyncOnly: true })
    : await loadSyncableChannels(
      parsed.data.channel_ids && parsed.data.channel_ids.length > 0
        ? { channelIds: parsed.data.channel_ids }
        : { onlyEnabled: true },
    );
  if (channels.length === 0) {
    return jsonError(parsed.data.designated_only ? "没有参与定时同步的渠道" : "没有可同步的渠道", 404);
  }

  const results: ChannelSyncResult[] = [];
  let totalCreated = 0;
  let totalDeleted = 0;

  for (const channel of channels) {
    try {
      const preview = await previewMissingModels(channel);
      if (preview.error) {
        results.push({ channel_id: channel.id, channel_name: channel.name, ok: false, message: preview.error });
        continue;
      }

      // 上游只返回被忽略的 `*` 时 upstream_count 为 0，不能笼统说「与本地一致」；
      // 缺失项可能全部被渠道排除名单过滤，同样要如实说明，而不是报「一致」
      const consistentMessage = preview.upstream_count === 0
        ? "上游只返回了被忽略的通配别名，无需同步。"
        : preview.excluded_count > 0
          ? `上游缺失的 ${preview.excluded_count} 个模型已被自动同步排除名单过滤。`
          : "上游模型与本地一致。";

      if (parsed.data.dry_run) {
        results.push({
          channel_id: channel.id,
          channel_name: channel.name,
          ok: true,
          message: preview.missing.length > 0 ? `发现 ${preview.missing.length} 个待同步模型。` : consistentMessage,
          upstream_count: preview.upstream_count,
          local_count: preview.local_count,
          missing: preview.missing,
          excluded_count: preview.excluded_count,
        });
        continue;
      }

      // 与定时任务一致：先删上游已下架的模型，再创建缺失项。批量手动同步同样全自动，
      // 否则「同步」与「清理」要分两次点，语义割裂
      let deleted = 0;
      if (preview.stale.length > 0) {
        const pruned = await executeStaleModelPrune(channel, preview.stale);
        deleted = pruned.deleted;
        totalDeleted += pruned.deleted;
      }

      // 预览已确认无缺失时不再进队列：否则会走成「缺失模型已被并发同步补齐」的提示
      if (preview.missing.length === 0) {
        results.push({
          channel_id: channel.id,
          channel_name: channel.name,
          ok: true,
          message: deleted > 0 ? `已删除 ${deleted} 个上游已下架模型。` : consistentMessage,
          excluded_count: preview.excluded_count,
          deleted,
        });
        continue;
      }

      const result = await executeMissingModelSync(channel, preview.missing, {
        isPublicOverride: parsed.data.is_public,
        loadModels: false,
      });
      if (!result) {
        results.push({ channel_id: channel.id, channel_name: channel.name, ok: true, message: deleted > 0 ? `已删除 ${deleted} 个上游已下架模型，缺失模型已被并发同步补齐。` : "缺失模型已被并发同步补齐。", excluded_count: preview.excluded_count, deleted });
        continue;
      }
      totalCreated += result.created;
      results.push({
        channel_id: channel.id,
        channel_name: channel.name,
        ok: true,
        message: deleted > 0 ? `已同步创建 ${result.created} 个模型，删除 ${deleted} 个上游已下架模型。` : `已同步创建 ${result.created} 个模型。`,
        created: result.created,
        deleted,
        whitelisted_groups: result.whitelisted_groups,
        excluded_count: preview.excluded_count,
      });
    } catch (error) {
      results.push({
        channel_id: channel.id,
        channel_name: channel.name,
        ok: false,
        message: error instanceof Error && error.message ? error.message : "同步执行失败。",
      });
    }
  }

  const failed = results.filter((item) => !item.ok).length;
  const totalExcluded = results.reduce((sum, item) => sum + (item.excluded_count ?? 0), 0);
  const changeParts = [
    totalCreated > 0 ? `新建 ${totalCreated} 个` : "",
    totalDeleted > 0 ? `删除 ${totalDeleted} 个` : "",
  ].filter(Boolean).join("、");
  const message = parsed.data.dry_run
    ? `已探测 ${results.length} 个渠道。`
    : failed > 0
      ? `已同步 ${totalCreated} 个模型、删除 ${totalDeleted} 个，${failed} 个渠道失败。`
      : changeParts
        ? `已${changeParts}模型，覆盖 ${results.length} 个渠道。`
        : totalExcluded > 0
          ? `上游缺失的 ${totalExcluded} 个模型已被自动同步排除名单过滤，覆盖 ${results.length} 个渠道。`
          : `上游模型与本地一致，覆盖 ${results.length} 个渠道。`;

  return jsonOk({
    message,
    data: {
      dry_run: parsed.data.dry_run,
      channel_count: results.length,
      failed_channels: failed,
      created: parsed.data.dry_run ? 0 : totalCreated,
      deleted: parsed.data.dry_run ? 0 : totalDeleted,
      results,
    },
  });
}
