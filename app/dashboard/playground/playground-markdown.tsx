"use client";

import { useEffect, useMemo, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { Check, Copy } from "lucide-react";
import { MARKDOWN_PURIFY_CONFIG } from "@/lib/shared/utils";
import { PreviewableBlock, previewableKindOf } from "./playground-previewable-block";
import type { PreviewableKind } from "./playground-previewable-block";

// 回复按 Markdown 渲染：模型输出的代码块、列表、表格都很常见，纯文本贴出来没法看。
// 渲染前统一过 DOMPurify，且只放行固定标签集合，避免模型吐出 HTML 把页面带走。
async function renderMarkdown(text: string) {
  const html = await marked.parse(text, { gfm: true, breaks: true });
  return DOMPurify.sanitize(html, MARKDOWN_PURIFY_CONFIG);
}

// ```svg / ```html / ```md 围栏里装的是能直接看的产物，整段源码贴出来等于没检查，
// 所以先把文本按围栏切开：能预览的交给 PreviewableBlock（React 组件，带切换按钮与主题变量），
// 剩下的仍交给 marked。切段而不是让 marked 自定义 renderer，是为了让预览块留在 React 树里。
// 按行扫描而不是一个整段正则：空围栏、CRLF 换行、比开启围栏更长的闭合围栏、
// 以及流式输出里还没写完的围栏，都能按 CommonMark 的直觉处理。
const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([\w-]*)[ \t]*$/;

type Segment =
  | { type: "markdown"; text: string }
  | { type: "previewable"; kind: PreviewableKind; source: string; open: boolean };

function splitPreviewableSegments(text: string): Segment[] {
  const lines = text.split(/\r?\n/);
  const segments: Segment[] = [];
  let pending: string[] = [];

  function flushMarkdown() {
    if (pending.length === 0) return;
    const joined = pending.join("\n");
    if (joined.trim()) segments.push({ type: "markdown", text: joined });
    pending = [];
  }

  for (let i = 0; i < lines.length; i += 1) {
    const open = OPEN_FENCE.exec(lines[i]);
    if (!open) {
      pending.push(lines[i]);
      continue;
    }
    const fence = open[1];
    const closer = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
    // 找不到闭合行就是流式输出还没写完，内容取到结尾，等下一帧再切
    let close = lines.length;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (closer.test(lines[j])) {
        close = j;
        break;
      }
    }
    const kind = previewableKindOf(open[2]);
    if (!kind) {
      // 普通代码块整段留给 marked：体内若恰好有一行 ```svg，不能当成真围栏切开
      for (let k = i; k < Math.min(close + 1, lines.length); k += 1) pending.push(lines[k]);
      i = close;
      continue;
    }
    flushMarkdown();
    segments.push({
      type: "previewable",
      kind,
      source: lines.slice(i + 1, close).join("\n"),
      open: close === lines.length,
    });
    i = close;
  }

  flushMarkdown();
  return segments;
}

export function MarkdownBlock({ text, streaming }: { text: string; streaming?: boolean }) {
  const segments = useMemo(() => splitPreviewableSegments(text), [text]);
  const hasPreviewable = segments.some((segment) => segment.type === "previewable");

  if (!hasPreviewable) return <MarkdownText text={text} />;

  return (
    <div className="space-y-2">
      {segments.map((segment, index) =>
        segment.type === "previewable" ? (
          <PreviewableBlock
            key={`${index}-${segment.kind}`}
            kind={segment.kind}
            source={segment.source}
            // 已经闭合的围栏可以立刻预览，只有还在写的最后一段才需要等
            streaming={Boolean(streaming) && segment.open}
          />
        ) : (
          <MarkdownText key={index} text={segment.text} />
        ),
      )}
    </div>
  );
}

// 流式期间 token 一路追着 text 进来，每个都解析一遍 Markdown 会把主线程顶住，
// 所以按帧合并：一帧最多渲染一次，视觉上仍是连续的。
function MarkdownText({ text }: { text: string }) {
  const [html, setHtml] = useState("");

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
