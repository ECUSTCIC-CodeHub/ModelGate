"use client";

import { useEffect, useState } from "react";
import { SectionTitle } from "@/components/dashboard/section-title";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/dashboard/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { authedFetch } from "@/lib/auth/client-auth";
import { getApiMessage } from "@/lib/shared/api-message";
import {
  clampUpstreamSyncIntervalMinutes,
  UPSTREAM_SYNC_INTERVAL_DEFAULT_MINUTES,
  UPSTREAM_SYNC_INTERVAL_MAX_MINUTES,
  UPSTREAM_SYNC_INTERVAL_MIN_MINUTES,
} from "@/lib/shared/utils";

type DesignatedChannel = {
  id: number;
  name: string;
  enabled: number;
};

export function UpstreamSyncSettingsCard({
  enabled,
  setEnabled,
  intervalMinutes,
  setIntervalMinutes,
}: {
  enabled: boolean;
  setEnabled: (value: boolean) => void;
  intervalMinutes: number;
  setIntervalMinutes: (value: number) => void;
}) {
  const { toast } = useToast();
  const [syncing, setSyncing] = useState(false);
  const [designatedChannels, setDesignatedChannels] = useState<DesignatedChannel[]>([]);
  const [scopeFailed, setScopeFailed] = useState(false);

  // 卡片随「网关与上游」标签页挂载，每次打开都重新拉取，渠道页改了开关后切回来即可看到新范围
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await authedFetch("/api/admin/channels?include_models=0");
        if (cancelled) return;
        if (!response.ok) {
          setScopeFailed(true);
          return;
        }
        const data = await response.json().catch(() => null);
        const rows = (data?.data ?? []) as Array<Record<string, unknown>>;
        setScopeFailed(false);
        // 只留展示范围需要的字段，不把整行（含脱敏 api_key、created_by 等）存进组件状态
        setDesignatedChannels(
          rows
            .filter((row) => row.auto_sync_models === 1)
            .map((row) => ({
              id: Number(row.id),
              name: String(row.name ?? ""),
              enabled: Number(row.enabled ?? 0),
            })),
        );
      } catch {
        if (!cancelled) setScopeFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const activeDesignated = designatedChannels.filter((channel) => channel.enabled === 1);
  const designatedNames = activeDesignated
    .map((channel) => channel.name)
    .slice(0, 3)
    .join("、");
  const designatedSummary = scopeFailed
    ? "渠道列表读取失败"
    : designatedChannels.length === 0
      ? "尚未指定参与同步的渠道"
      : activeDesignated.length === 0
        ? "已指定的渠道均被禁用，暂不参与同步"
        : activeDesignated.length > 3
          ? `${designatedNames} 等 ${activeDesignated.length} 个渠道`
          : designatedNames;

  async function runSync() {
    setSyncing(true);
    try {
      const response = await authedFetch("/api/admin/channels/sync-models", {
        method: "POST",
        body: JSON.stringify({ dry_run: false, designated_only: true }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        toast({ variant: "error", description: getApiMessage(data, "同步失败。") });
        return;
      }
      const failedChannels = Number((data?.data as { failed_channels?: number } | undefined)?.failed_channels ?? 0);
      toast({
        variant: failedChannels > 0 ? "warning" : "success",
        description: getApiMessage(data, failedChannels > 0 ? "同步完成，但有渠道失败。" : "同步完成。"),
        durationMs: 6000,
      });
    } catch {
      toast({ variant: "error", description: "请求网络异常，请稍后重试。" });
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <SectionTitle
          title="上游模型定时同步"
          description="定时对在「渠道管理」中开启「参与定时同步」的渠道拉取上游 /models，把本地尚未创建的模型自动创建（别名与真实模型同名），并写入开启「自动接收新模型」的用户组白名单。未开启该开关或渠道禁用时不参与同步；单渠道失败只记录服务端日志，不影响其它渠道与后续轮次。"
        />
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Checkbox
              checked={enabled}
              onCheckedChange={(checked) => setEnabled(checked === true)}
            />
            <div>
              <Label>开启定时同步</Label>
              <p className="text-xs text-[var(--color-foreground-muted)]">
                关闭后不再自动同步；下方「立即同步一次」为手动触发，不受此开关限制，同样只处理同步范围内的渠道。
              </p>
            </div>
          </div>

          <div className="space-y-1">
            <Label>同步范围</Label>
            <p className="text-xs text-[var(--color-foreground-muted)]">
              当前将同步：{designatedSummary}。在「渠道管理」编辑渠道并开启「参与定时同步」后才会进入同步范围；未开启或渠道已被禁用时跳过。
            </p>
          </div>

          <div className="space-y-2">
            <Label>同步间隔（分钟）</Label>
            <Input
              type="number"
              min={UPSTREAM_SYNC_INTERVAL_MIN_MINUTES}
              max={UPSTREAM_SYNC_INTERVAL_MAX_MINUTES}
              value={intervalMinutes}
              onChange={(e) => setIntervalMinutes(Number(e.target.value) || 0)}
              onBlur={(e) => setIntervalMinutes(clampUpstreamSyncIntervalMinutes(e.target.value))}
            />
            <p className="text-xs text-[var(--color-foreground-muted)]">
              范围 {UPSTREAM_SYNC_INTERVAL_MIN_MINUTES}-{UPSTREAM_SYNC_INTERVAL_MAX_MINUTES}，默认 {UPSTREAM_SYNC_INTERVAL_DEFAULT_MINUTES}。任务每分钟检查一次是否已到间隔，每轮开始前重读设置，保存后下一轮即生效。
            </p>
          </div>

          <ConfirmDialog
            trigger={
              <Button type="button" variant="outline" disabled={syncing || scopeFailed || activeDesignated.length === 0}>
                {syncing ? "同步中…" : "立即同步一次"}
              </Button>
            }
            title="立即同步参与定时同步的渠道？"
            description={
              scopeFailed
                ? "无法读取渠道列表，请刷新页面后重试。"
                : designatedChannels.length === 0
                  ? "当前没有开启「参与定时同步」的渠道，请先在渠道管理中开启该开关。"
                  : activeDesignated.length === 0
                    ? "已指定的渠道均被禁用，暂不参与同步。"
                    : `将拉取这 ${activeDesignated.length} 个渠道的上游模型列表，把本地缺失的模型创建入库，并写入开启自动接收的用户组白名单。此操作会新增模型数据。`
            }
            confirmText="确认同步"
            onConfirm={() => void runSync()}
          />
          <p className="text-xs text-[var(--color-foreground-muted)]">
            {scopeFailed
              ? "无法读取渠道列表，请刷新页面后重试。"
              : designatedChannels.length === 0
                ? "没有可手动同步的渠道。"
                : activeDesignated.length === 0
                  ? "已指定的渠道均被禁用，暂不参与同步。"
                  : `手动同步也只处理这 ${activeDesignated.length} 个渠道。`}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
