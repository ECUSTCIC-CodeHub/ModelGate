"use client";

import { useRef, type ClipboardEvent, type KeyboardEvent } from "react";
import { Braces, Send, Square } from "lucide-react";
import { Button } from "@/components/ui/button";

export function PlaygroundComposer({
  draft,
  running,
  disabled,
  endpoint,
  model,
  onDraftChange,
  onSend,
  onStop,
  onPasteImage,
  onToggleRequestPreview,
}: {
  draft: string;
  running: boolean;
  disabled: boolean;
  endpoint: string;
  model: string;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onPasteImage: (file: File) => void;
  onToggleRequestPreview: () => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter 发送、Shift+Enter 换行；输入法组字过程中的回车不当作发送
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!running && !disabled) onSend();
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (!file) continue;
      event.preventDefault();
      onPasteImage(file);
      return;
    }
  }

  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] shadow-[var(--shadow-sm)] focus-within:border-[var(--color-accent)]/60">
      <textarea
        ref={textareaRef}
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        placeholder="输入消息。Enter 发送，Shift+Enter 换行；可直接粘贴截图"
        rows={3}
        disabled={disabled}
        className="block w-full resize-none bg-transparent px-3.5 py-3 text-sm leading-6 text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-foreground-subtle)] disabled:cursor-not-allowed"
      />
      <div className="flex items-center justify-between gap-2 border-t border-[var(--color-border)] px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleRequestPreview}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
          >
            <Braces className="size-3.5" />
            请求体
          </button>
          <span className="min-w-0 truncate font-mono text-[11px] text-[var(--color-foreground-subtle)]" title={`${model || "未选择模型"} · POST ${endpoint}`}>
            {model || "未选择模型"} · POST {endpoint}
          </span>
        </div>
        {running ? (
          <Button variant="outline" size="sm" onClick={onStop}>
            <Square className="size-3.5" />
            停止
          </Button>
        ) : (
          <Button size="sm" onClick={onSend} disabled={disabled || !draft.trim()}>
            <Send className="size-3.5" />
            发送
          </Button>
        )}
      </div>
    </div>
  );
}
