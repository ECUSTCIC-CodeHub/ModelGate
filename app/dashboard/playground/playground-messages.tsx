"use client";

import { Pencil, RotateCcw, Sparkles, TriangleAlert, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/shared/utils";
import type { PlaygroundMessage } from "./playground-model";
import { CopyButton, MarkdownBlock, StreamingCaret } from "./playground-markdown";

function formatDuration(ms: number | null) {
  if (ms === null || !Number.isFinite(ms)) return "-";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function formatTokens(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "-";
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);
}

function MessageMeta({ message }: { message: PlaygroundMessage }) {
  if (message.role !== "assistant") return null;
  const tps = message.outputTokens !== null && message.durationMs !== null && message.durationMs > 0
    ? message.outputTokens / (message.durationMs / 1000)
    : null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--color-foreground-subtle)]">
      <span>首字 {formatDuration(message.firstTokenMs)}</span>
      <span>耗时 {formatDuration(message.durationMs)}</span>
      <span>入 {formatTokens(message.inputTokens)} / 出 {formatTokens(message.outputTokens)}</span>
      {tps !== null ? <span>{tps.toFixed(1)} tok/s</span> : null}
      {message.status === "interrupted" ? <span className="text-[var(--color-destructive)]">响应中断</span> : null}
      {message.status === "stopped" ? <span>已手动停止</span> : null}
    </div>
  );
}

export function PlaygroundMessages({
  messages,
  running,
  onRetry,
  onEdit,
}: {
  messages: PlaygroundMessage[];
  running: boolean;
  onRetry: () => void;
  onEdit: () => void;
}) {
  const lastUserIndex = messages.map((message) => message.role).lastIndexOf("user");

  return (
    <div className="space-y-4">
      {messages.map((message, index) => {
        const isUser = message.role === "user";
        const isLastAssistant = !isUser && index === messages.length - 1;
        if (isUser) {
          return (
            <div key={message.id} className="flex flex-row-reverse items-start gap-2.5">
              <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-foreground)] text-[var(--color-bg)]">
                <User className="size-3.5" />
              </div>
              <div className="group min-w-0 max-w-[85%] space-y-1">
                {message.images.length > 0 ? (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {message.images.map((image, imageIndex) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        key={`${imageIndex}-${image.slice(-12)}`}
                        src={image}
                        alt={`附图 ${imageIndex + 1}`}
                        className="size-20 rounded-md border border-[var(--color-border)] object-cover"
                      />
                    ))}
                  </div>
                ) : null}
                <div className="whitespace-pre-wrap break-words rounded-lg rounded-tr-sm border border-[var(--color-accent)]/25 bg-[var(--color-accent-muted)] px-3 py-2 text-sm leading-6 text-[var(--color-foreground)]">
                  {message.content}
                </div>
                {index === lastUserIndex ? (
                  <div className={cn("flex justify-end gap-1", running && "hidden")}>
                    <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={onEdit}>
                      <Pencil className="size-3" />
                      编辑
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          );
        }

        return (
          <div key={message.id} className="flex items-start gap-2.5">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-full border border-[var(--color-accent)]/30 bg-[var(--color-accent-muted)] text-[var(--color-accent)]">
              <Sparkles className="size-3.5" />
            </div>
            <div className="min-w-0 max-w-[85%] space-y-1">
              {message.reasoning ? (
                <details className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-hover)] px-2.5 py-1.5 text-xs">
                  <summary className="cursor-pointer select-none text-[var(--color-foreground-muted)]">思考过程</summary>
                  <p className="mt-1.5 whitespace-pre-wrap break-words leading-5 text-[var(--color-foreground-muted)]">
                    {message.reasoning}
                  </p>
                </details>
              ) : null}

              {/* 错误只补一条提示，不替代正文：截断或上游报错时用户已经拿到的内容不能凭空消失 */}
              {message.status === "error" ? (
                <div className="flex items-start gap-2 rounded-lg border border-[var(--color-destructive-border)] bg-[var(--color-destructive-muted)] px-3 py-2 text-sm text-[var(--color-destructive)]">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                  <span className="break-words">{message.error || "试跑失败。"}</span>
                </div>
              ) : null}
              {message.content || message.status !== "error" ? (
                <div className="rounded-lg rounded-tl-sm border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 py-2">
                  {message.content ? <MarkdownBlock text={message.content} streaming={message.status === "streaming"} /> : null}
                  {message.status === "streaming" && !message.content ? (
                    <p className="text-sm text-[var(--color-foreground-subtle)]">
                      {message.reasoning ? "正在整理回复…" : "等待首个 token…"}
                    </p>
                  ) : null}
                  {message.status === "streaming" ? <StreamingCaret /> : null}
                  {/* 正常结束却既没有正文也没有错误，多半是上游只给了推理内容，得说清楚；
                     手动停止与中断另有状态文案，不在这里重复解释 */}
                  {message.content === "" && message.status === "done" ? (
                    <p className="text-sm text-[var(--color-foreground-subtle)]">
                      {message.reasoning ? "上游只返回了推理内容，没有正文。" : "上游没有返回内容。"}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="flex items-center gap-1">
                <MessageMeta message={message} />
                {message.content ? <CopyButton text={message.content} /> : null}
                {isLastAssistant && !running ? (
                  <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={onRetry}>
                    <RotateCcw className="size-3" />
                    重试
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
