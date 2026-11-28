"use client";

import { useRef, useState } from "react";
import { useToast } from "@/components/ui/toast";
import { authedFetch } from "@/lib/auth/client-auth";
import { getApiMessage } from "@/lib/shared/api-message";
import type { Channel, SyncModelsPreview } from "./channel-model";

// 同步上游模型：先预览（dry_run）找出本地缺失项，再由管理员确认创建。
// 与清理模型（prune）互补：清理处理「上游已没有」，同步处理「本地还没有」。
export function useModelSync({
  channels,
  loadChannels,
}: {
  channels: Channel[];
  loadChannels: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [previewingChannelIds, setPreviewingChannelIds] = useState<Set<number>>(new Set());
  const previewingRef = useRef<Set<number>>(new Set());
  const [syncPreview, setSyncPreview] = useState<SyncModelsPreview | null>(null);
  const [selectedSyncIds, setSelectedSyncIds] = useState<Set<string>>(new Set());
  const [syncing, setSyncing] = useState(false);

  // 预览中连点同一渠道的按钮：用 ref 同步判重，按钮 disabled 只是兜底
  function markPreviewing(channelId: number): boolean {
    if (previewingRef.current.has(channelId)) return false;
    previewingRef.current = new Set(previewingRef.current).add(channelId);
    setPreviewingChannelIds(previewingRef.current);
    return true;
  }

  function unmarkPreviewing(channelId: number) {
    const next = new Set(previewingRef.current);
    next.delete(channelId);
    previewingRef.current = next;
    setPreviewingChannelIds(next);
  }

  async function startSync(channelId: number) {
    const channel = channels.find((item) => item.id === channelId);
    if (!channel) {
      toast({ variant: "error", description: "渠道不存在，请刷新页面后重试。" });
      return;
    }
    if (!markPreviewing(channelId)) return;
    try {
      const response = await authedFetch(`/api/admin/channels/${channelId}/sync-models`, {
        method: "POST",
        body: JSON.stringify({ dry_run: true }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        toast({ variant: "error", description: getApiMessage(data, "拉取上游模型失败。") });
        return;
      }

      const result = data?.data as SyncModelsPreview | undefined;
      if (!result) {
        toast({ variant: "error", description: "同步结果解析失败。" });
        return;
      }
      if (result.missing.length === 0) {
        toast({ variant: "info", description: `上游 ${result.upstream_count} 个模型均已在本地创建。` });
        return;
      }

      setSyncPreview({
        channel_id: result.channel_id,
        channel_name: result.channel_name || channel.name,
        upstream_count: result.upstream_count,
        local_count: result.local_count,
        missing: result.missing,
      });
      setSelectedSyncIds(new Set(result.missing));
    } catch {
      toast({ variant: "error", description: "请求网络异常，请稍后重试。" });
    } finally {
      unmarkPreviewing(channelId);
    }
  }

  function closeSyncDialog() {
    if (syncing) return;
    setSyncPreview(null);
    setSelectedSyncIds(new Set());
  }

  function toggleSyncModel(id: string, selected: boolean) {
    setSelectedSyncIds((prev) => {
      const next = new Set(prev);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function selectSyncModels(ids: string[], selected: boolean) {
    setSelectedSyncIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  async function confirmSync() {
    const preview = syncPreview;
    if (!preview || syncing) return;

    const ids = preview.missing.filter((id) => selectedSyncIds.has(id));
    if (ids.length === 0) {
      toast({ variant: "error", description: "请至少勾选一个要同步的模型。" });
      return;
    }

    setSyncing(true);
    try {
      const response = await authedFetch(`/api/admin/channels/${preview.channel_id}/sync-models`, {
        method: "POST",
        body: JSON.stringify({ dry_run: false, ids }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        toast({ variant: "error", description: getApiMessage(data, "同步模型失败。") });
        return;
      }

      const payload = data?.data as { created?: number; whitelisted_groups?: number } | undefined;
      const created = payload?.created ?? ids.length;
      const whitelistedGroups = payload?.whitelisted_groups ?? 0;

      toast({
        variant: "success",
        description:
          whitelistedGroups > 0
            ? `已同步创建 ${created} 个模型，写入 ${whitelistedGroups} 个用户组白名单。`
            : `已同步创建 ${created} 个模型。`,
        durationMs: 6000,
      });

      setSyncPreview(null);
      setSelectedSyncIds(new Set());
      await loadChannels();
    } catch {
      toast({ variant: "error", description: "请求网络异常，请稍后重试。" });
    } finally {
      setSyncing(false);
    }
  }

  return {
    closeSyncDialog,
    confirmSync,
    previewingChannelIds,
    selectSyncModels,
    selectedSyncIds,
    startSync,
    syncPreview,
    syncing,
    toggleSyncModel,
  };
}
