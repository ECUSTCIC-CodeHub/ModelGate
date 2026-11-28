"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { SyncModelsPreview } from "./channel-model";

export function SyncModelDialog({
  open,
  result,
  selectedIds,
  syncing,
  onOpenChange,
  onToggleModel,
  onSelectModels,
  onConfirm,
}: {
  open: boolean;
  result: SyncModelsPreview | null;
  selectedIds: Set<string>;
  syncing: boolean;
  onOpenChange: (open: boolean) => void;
  onToggleModel: (id: string, selected: boolean) => void;
  onSelectModels: (ids: string[], selected: boolean) => void;
  onConfirm: () => void;
}) {
  // 搜索词随预览结果一起存：换了渠道或重新拉取后旧关键词自动失效，
  // 不需要用 effect 里 setState 重置（那会触发级联渲染）。
  const [queryState, setQueryState] = useState<{ source: SyncModelsPreview | null; value: string }>({
    source: result,
    value: "",
  });
  const query = queryState.source === result ? queryState.value : "";
  const normalizedQuery = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    const list = result?.missing ?? [];
    return list.filter((id) => !normalizedQuery || id.toLowerCase().includes(normalizedQuery));
  }, [result, normalizedQuery]);

  const missing = result?.missing ?? [];
  const selectedCount = missing.filter((id) => selectedIds.has(id)).length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl"
        onInteractOutside={(event) => {
          if (syncing) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (syncing) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>同步上游模型</DialogTitle>
          <DialogDescription>
            将上游 /models 中存在但本地尚未创建的模型批量创建，别名与真实模型默认同名。
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            <div className="space-y-1 text-sm">
              <p className="text-[var(--color-foreground)]">渠道：{result.channel_name}</p>
              <p className="text-[var(--color-foreground-muted)]">
                上游返回 {result.upstream_count} 个 · 本地 {result.local_count} 个 · 待同步 {missing.length} 个
              </p>
            </div>

            <Input
              placeholder="搜索模型 ID"
              value={query}
              onChange={(event) => setQueryState({ source: result, value: event.target.value })}
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[var(--color-foreground-muted)]">已选择 {selectedCount} 个模型。</p>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => onSelectModels(filtered, true)}>
                  全选当前筛选
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => onSelectModels(filtered, false)}>
                  清空当前筛选
                </Button>
              </div>
            </div>

            <div className="max-h-[50dvh] shrink-0 overflow-y-auto rounded-xl border border-[var(--color-border)]">
              {filtered.length > 0 ? (
                filtered.map((id) => (
                  <label
                    key={id}
                    className="flex cursor-pointer items-center justify-between gap-3 border-b border-[var(--color-border)] px-3 py-2 last:border-b-0 hover:bg-[var(--color-surface-hover)]"
                  >
                    <p className="truncate font-mono text-sm text-[var(--color-foreground)]">{id}</p>
                    <Checkbox
                      checked={selectedIds.has(id)}
                      onCheckedChange={(checked) => onToggleModel(id, checked === true)}
                    />
                  </label>
                ))
              ) : (
                <p className="px-3 py-8 text-center text-sm text-[var(--color-foreground-muted)]">没有匹配的模型。</p>
              )}
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={syncing} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" disabled={syncing || selectedCount === 0} onClick={onConfirm}>
            {syncing ? "同步中…" : `确认同步 ${selectedCount} 个模型`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
