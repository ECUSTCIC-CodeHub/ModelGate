"use client";

import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { Check, Copy } from "lucide-react";
import { MARKDOWN_PURIFY_CONFIG } from "@/lib/shared/utils";

// 回复按 Markdown 渲染：模型输出的代码块、列表、表格都很常见，纯文本贴出来没法看。
// 渲染前统一过 DOMPurify，且只放行固定标签集合，避免模型吐出 HTML 把页面带走。
async function renderMarkdown(text: string) {
  const html = await marked.parse(text, { gfm: true, breaks: true });
  return DOMPurify.sanitize(html, MARKDOWN_PURIFY_CONFIG);
}

export function MarkdownBlock({ text }: { text: string }) {
  const [html, setHtml] = useState("");

  // 流式期间 token 一路追着 text 进来，每个都解析一遍 Markdown 会把主线程顶住，
  // 所以按帧合并：一帧最多渲染一次，视觉上仍是连续的。
  useEffect(() => {
    let cancelled = false;
    const frame = requestAnimationFrame(() => {
      void renderMarkdown(text).then((next) => {
        if (!cancelled) setHtml(next);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [text]);

  return <div className="markdown-body text-[0.9375rem]" dangerouslySetInnerHTML={{ __html: html }} />;
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {label ?? (copied ? "已复制" : "复制")}
    </button>
  );
}

export function StreamingCaret() {
  return (
    <span
      aria-hidden
      className="ml-0.5 inline-block h-4 w-[2px] animate-pulse rounded-sm bg-[var(--color-accent)] align-middle"
    />
  );
}
