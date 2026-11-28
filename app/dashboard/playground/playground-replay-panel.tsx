"use client";

import { useState } from "react";
import { History, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/shared/utils";
import { fetchPlaygroundReplay, type PlaygroundReplayResponse } from "./playground-api";

function formatLatency(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "-";
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`;
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

// 网关只记录用量与状态，不存请求正文，所以这里能给的是「上一轮到底成没成、花了多少」，
// 不能假装能把对话内容找回来。
export function PlaygroundReplayPanel({ model, keyId }: { model: string; keyId: number | null }) {
  const [loading, setLoading] = useState(false);
  const [replay, setReplay] = useState<PlaygroundReplayResponse | null>(null);
  const [message, setMessage] = useState("");

  async function load() {
    if (!model) {
      setMessage("请先选择模型。");
      return;
    }
    setLoading(true);
    setMessage("");
    const result = await fetchPlaygroundReplay({ key_id: keyId, model });
    setLoading(false);
    if (!result.ok) {
      setReplay(null);
      setMessage(result.message);
      return;
    }
    setReplay(result.replay);
  }

  const latest = replay?.latest ?? null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-[var(--color-foreground-muted)]">最近一次请求</p>
        <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="size-3 animate-spin" /> : <History className="size-3" />}
          查询
        </Button>
      </div>

      {message ? <p className="text-[11px] text-[var(--color-foreground-subtle)]">{message}</p> : null}

      {latest ? (
        <div className="space-y-1 rounded-md border border-[var(--color-border)] px-2.5 py-2 font-mono text-[11px] text-[var(--color-foreground-secondary)]">
          <div className="flex items-center justify-between gap-2">
            <span className={cn("truncate", latest.status_code >= 400 && "text-[var(--color-destructive)]")}>
              #{latest.id} · {latest.status_code}
            </span>
            <span className="shrink-0 text-[var(--color-foreground-subtle)]">{formatTime(latest.created_at)}</span>
          </div>
          <p className="text-[var(--color-foreground-subtle)]">实际模型 {latest.real_model ?? "-"}</p>
          <p>
            首字 {formatLatency(latest.first_token_latency_ms)} · 耗时 {formatLatency(latest.latency_ms)}
          </p>
          <p>
            入 {latest.prompt_tokens ?? "-"} / 出 {latest.completion_tokens ?? "-"} / 合计 {latest.total_tokens ?? "-"}
          </p>
          {latest.error_message ? (
            <p className="break-words text-[var(--color-destructive)]">{latest.error_message}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}