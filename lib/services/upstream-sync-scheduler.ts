import { getGatewaySettings } from "@/lib/core/settings";
import { clampUpstreamSyncIntervalMinutes } from "@/lib/shared/utils";
import { isAutoSyncExcluded, parseAutoSyncExcludesResult } from "@/lib/gateway/channel-sync-exclude";
import {
  executeMissingModelSync,
  loadSyncableChannels,
  previewMissingModels,
  type SyncableChannelRow,
} from "@/lib/services/upstream-model-sync";

// 固定 1 分钟检查一次「距上次运行是否已到设定间隔」：间隔与开关都在每一轮重新读设置，
// 管理员改完即对下一轮生效，不会像注册时固定 setInterval 那样要等进程重启。
const TICK_INTERVAL_MS = 60_000;
const INITIAL_DELAY_MS = 60_000;

let started = false;
let running = false;
let lastRunStartedAt = 0;

type UpstreamSyncRoundSummary = {
  channelCount: number;
  failedChannels: number;
  skippedChannels: number;
  created: number;
};

// 同一份异常名单只打一次错误日志：名单修好前每轮都重复报错只会淹没日志
const reportedDirtyExcludes = new Set<string>();

// 单轮同步：只处理「参与定时同步」的启用渠道，逐渠道「拉上游 -> 有缺失才写库」。单渠道失败只记录日志，
// 不影响其它渠道；模型创建与白名单写入由共享服务内部的串行队列与事务保证幂等。
async function runUpstreamSyncRound(channels: SyncableChannelRow[]): Promise<UpstreamSyncRoundSummary> {
  let failedChannels = 0;
  let skippedChannels = 0;
  let created = 0;

  for (const channel of channels) {
    try {
      const preview = await previewMissingModels(channel);
      if (preview.error) {
        failedChannels += 1;
        console.error(`[upstream-sync] 渠道 ${channel.id}（${channel.name}）拉取上游模型失败：${preview.error}`);
        continue;
      }
      if (preview.missing.length === 0) continue;

      // 渠道级排除名单只作用于定时任务：命中的上游模型既不预览也不创建，
      // 管理员需要它们时可在手动同步或模型管理里显式创建
      const excludeConfig = parseAutoSyncExcludesResult(channel.auto_sync_exclude);
      if (excludeConfig.dirty) {
        // fail-closed：名单存坏了就跳过该渠道，避免把管理员本想排除的模型建出来
        skippedChannels += 1;
        const key = `${channel.id}:${channel.auto_sync_exclude}`;
        if (!reportedDirtyExcludes.has(key)) {
          reportedDirtyExcludes.add(key);
          console.error(`[upstream-sync] 渠道 ${channel.id}（${channel.name}）的自动同步排除名单无法解析，已跳过该渠道；请到渠道管理修正或清空该字段`);
        }
        continue;
      }
      const missing = preview.missing.filter((id) => !isAutoSyncExcluded(id, excludeConfig.patterns));
      if (missing.length === 0) continue;

      const result = await executeMissingModelSync(channel, missing, { loadModels: false });
      if (!result) continue;
      created += result.created;
      console.log(`[upstream-sync] 渠道 ${channel.id}（${channel.name}）新建 ${result.created} 个模型，写入 ${result.whitelisted_groups} 个用户组白名单`);
    } catch (error) {
      failedChannels += 1;
      console.error(`[upstream-sync] 渠道 ${channel.id}（${channel.name}）同步失败：`, error instanceof Error ? error.message : error);
    }
  }

  return { channelCount: channels.length, failedChannels, skippedChannels, created };
}

function scheduleTick(delayMs: number) {
  setTimeout(() => { void tick(); }, delayMs).unref();
}

async function tick(): Promise<void> {
  if (running) {
    scheduleTick(TICK_INTERVAL_MS);
    return;
  }
  running = true;
  try {
    const settings = await getGatewaySettings();
    if (settings.upstream_sync_enabled !== 1) return;

    const intervalMs = clampUpstreamSyncIntervalMinutes(settings.upstream_sync_interval_minutes) * 60_000;
    if (lastRunStartedAt > 0 && Date.now() - lastRunStartedAt < intervalMs) return;

    // 只同步管理员在渠道里勾选「参与定时同步」的启用渠道；未指定的渠道不参与
    const channels = await loadSyncableChannels({ onlyEnabled: true, autoSyncOnly: true });
    // 没有可同步渠道的空轮不消耗间隔：管理员随后新开一个渠道时，下一分钟就能被同步，
    // 不必等满一个完整间隔（最坏 24 小时）
    if (channels.length === 0) return;

    // 记录「开始时间」而不是「成功时间」：某轮上游整体不可用时也按间隔退避，
    // 否则每轮都失败会退化成每分钟重试一遍所有渠道。
    lastRunStartedAt = Date.now();
    const summary = await runUpstreamSyncRound(channels);
    if (summary.created > 0 || summary.failedChannels > 0 || summary.skippedChannels > 0) {
      console.log(
        `[upstream-sync] 本轮完成：${summary.channelCount} 个渠道，新建 ${summary.created} 个模型，失败 ${summary.failedChannels} 个渠道`
        + (summary.skippedChannels > 0 ? `，跳过 ${summary.skippedChannels} 个渠道（排除名单异常）` : ""),
      );
    }
  } catch (error) {
    // 读设置或查渠道失败不影响网关运行，下一轮再试
    console.error("[upstream-sync] 定时同步执行失败：", error instanceof Error ? error.message : error);
  } finally {
    running = false;
    scheduleTick(TICK_INTERVAL_MS);
  }
}

export function startUpstreamModelSyncJob() {
  if (started) return;
  started = true;
  scheduleTick(INITIAL_DELAY_MS);
}
