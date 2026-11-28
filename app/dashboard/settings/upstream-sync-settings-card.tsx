"use client";

import { useState } from "react";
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

  async function runSync() {
    setSyncing(true);
    try {
      const response = await authedFetch("/api/admin/channels/sync-models", {
        method: "POST",
        body: JSON.stringify({ dry_run: false }),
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
          description="定时对每个启用渠道拉取上游 /models，把本地尚未创建的模型自动创建（别名与真实模型同名），并写入开启「自动接收新模型」的用户组白名单。单渠道失败只记录服务端日志，不影响其它渠道与后续轮次。"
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
                关闭后不再自动同步；下方「立即同步一次」为手动触发，不受此开关限制。
              </p>
            </div>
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
              <Button type="button" variant="outline" disabled={syncing}>
                {syncing ? "同步中…" : "立即同步一次"}
              </Button>
            }
            title="立即同步所有启用渠道的上游模型？"
            description="将拉取全部启用渠道的上游模型列表，把本地缺失的模型创建入库，并写入开启自动接收的用户组白名单。此操作会新增模型数据。"
            confirmText="确认同步"
            onConfirm={() => void runSync()}
          />
        </div>
      </CardContent>
    </Card>
  );
}
