export const dynamic = "force-dynamic";

import { z } from "zod";
import { gatewayDb } from "@/lib/core/db";
import { ensureAdminWeb } from "@/lib/auth/guards";
import { jsonError, jsonOk } from "@/lib/core/http";
import { readJsonBodyCapped } from "@/lib/core/request-body";
import { previewMissingModels, executeMissingModelSync, SYNCABLE_CHANNEL_COLUMNS, type SyncableChannelRow } from "@/lib/services/upstream-model-sync";

const bodySchema = z.object({
  dry_run: z.boolean().optional().default(true),
  // dry_run=false 时可显式指定要创建的模型 ID；缺省表示创建全部缺失项
  ids: z.array(z.string().min(1)).max(2000).optional(),
  // 覆盖新建模型的可见性；缺省沿用系统设置 default_model_is_public
  is_public: z.boolean().optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await ensureAdminWeb(request);
  if ("error" in guard) return guard.error;

  const { id } = await context.params;
  const channel = await gatewayDb.queryOne<SyncableChannelRow>(
    `SELECT ${SYNCABLE_CHANNEL_COLUMNS} FROM channels WHERE id = ? AND deleted_at IS NULL`,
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

  const preview = await previewMissingModels(channel);
  if (preview.error) return jsonError(preview.error, preview.error_status ?? 502);

  if (parsed.data.dry_run) {
    return jsonOk({
      message:
        preview.missing.length > 0
          ? `上游发现 ${preview.missing.length} 个本地尚未创建的模型。`
          : preview.excluded_count > 0
            ? `上游缺失的 ${preview.excluded_count} 个模型已被自动同步排除名单过滤。`
            : preview.upstream_count === 0
              ? "上游只返回了被忽略的通配别名，无需同步。"
              : "上游模型均已在本地创建，无需同步。",
      data: preview,
    });
  }

  // 只按缺失项放行：显式传入但不在缺失项内的 ID 忽略；一个都不在缺失项内时按「没有可同步的模型」处理，
  // 与重构前的过滤语义保持一致
  const missingKeys = new Set(preview.missing.map((value) => value.trim().toLowerCase()));
  const requestedIds = parsed.data.ids
    ?.map((value) => value.trim())
    .filter((value) => value && missingKeys.has(value.toLowerCase()));
  if (parsed.data.ids !== undefined && (!requestedIds || requestedIds.length === 0)) {
    return jsonError("没有可同步的模型", 400);
  }

  const result = await executeMissingModelSync(channel, preview.missing, {
    requestedIds,
    isPublicOverride: parsed.data.is_public,
    loadModels: true,
  });
  if (!result) return jsonError("没有可同步的模型", 400);

  return jsonOk({
    message:
      result.whitelisted_groups > 0
        ? `已同步创建 ${result.created} 个模型，并写入 ${result.whitelisted_groups} 个用户组的模型白名单。`
        : `已同步创建 ${result.created} 个模型。`,
    data: result,
  });
}
