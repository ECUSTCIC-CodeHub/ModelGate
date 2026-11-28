"use client";

import { useEffect, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { Code2, Eye } from "lucide-react";
import { MARKDOWN_PURIFY_CONFIG, cn } from "@/lib/shared/utils";

// 模型回复里最常出现的三种「能直接看」的产物：SVG 图形、HTML 片段、Markdown 文档。
// 源码贴出来几乎没法判断对不对，所以默认给预览，再切回源码看原始文本。
export type PreviewableKind = "svg" | "html" | "markdown";

const KIND_LABEL: Record<PreviewableKind, string> = {
  svg: "SVG",
  html: "HTML",
  markdown: "Markdown",
};

const KIND_ALIASES: Record<string, PreviewableKind> = {
  svg: "svg",
  html: "html",
  htm: "html",
  md: "markdown",
  markdown: "markdown",
};

export function previewableKindOf(lang: string): PreviewableKind | null {
  return KIND_ALIASES[lang.trim().toLowerCase()] ?? null;
}

// SVG 与 HTML 一律塞进 sandbox="" 的 iframe：脚本不能执行、同源访问被切断，
// 模型写的 <style> 也只作用于它自己的文档，不会把操练场页面改坏。
// 唯一的残留面是子资源加载，所以再补一条 CSP：只放行 data: 图片与内联样式。
function buildPreviewDocument(kind: "svg" | "html", source: string) {
  const body =
    kind === "svg"
      ? `<div class="stage">${source}</div>`
      : source;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>
:root { color-scheme: light dark; }
html, body { margin: 0; }
body { padding: 12px; font: 14px/1.7 system-ui, -apple-system, "Segoe UI", "PingFang SC", sans-serif; background: transparent; }
.stage { display: flex; justify-content: center; align-items: flex-start; }
</style></head><body>${body}</body></html>`;
}

async function renderMarkdownPreview(source: string) {
  const html = await marked.parse(source, { gfm: true, breaks: false });
  return DOMPurify.sanitize(html, MARKDOWN_PURIFY_CONFIG);
}

export function PreviewableBlock({
  kind,
  source,
  streaming,
}: {
  kind: PreviewableKind;
  source: string;
  streaming: boolean;
}) {
  const [mode, setMode] = useState<"preview" | "source">("preview");

  // 生成中源码还在长，预览会不停重排、还会渲染半截图形，所以先只给源码并标明状态
  if (streaming) {
    return (
      <div className="overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-hover)] px-2 py-1">
          <span className="text-[11px] text-[var(--color-foreground-muted)]">{KIND_LABEL[kind]} · 生成中</span>
        </div>
        <pre className="max-h-[24rem] overflow-auto px-3 py-2 font-mono text-[12px] leading-5 text-[var(--color-foreground-secondary)]">
          {source}
        </pre>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-surface)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-hover)] px-2 py-1">
        <span className="text-[11px] text-[var(--color-foreground-muted)]">{KIND_LABEL[kind]}</span>
        <ModeToggle mode={mode} onChange={setMode} />
      </div>
      {mode === "source" ? (
        <pre className="max-h-[28rem] overflow-auto px-3 py-2 font-mono text-[12px] leading-5 text-[var(--color-foreground-secondary)]">
          {source}
        </pre>
      ) : kind === "markdown" ? (
        <MarkdownPreview source={source} />
      ) : (
        <iframe
          title={`${KIND_LABEL[kind]} 预览`}
          sandbox=""
          srcDoc={buildPreviewDocument(kind, source)}
          className="h-[24rem] w-full resize-y border-0 bg-transparent"
        />
      )}
    </div>
  );
}

// marked 是异步的：源码一变就重新解析，旧解析用取消标志作废，防止覆盖新内容
function MarkdownPreview({ source }: { source: string }) {
  const [html, setHtml] = useState("");
  useEffect(() => {
    let cancelled = false;
    void renderMarkdownPreview(source).then((next) => {
      if (!cancelled) setHtml(next);
    });
    return () => {
      cancelled = true;
    };
  }, [source]);
  return (
    <div className="markdown-body max-h-[28rem] overflow-auto px-3 py-2" dangerouslySetInnerHTML={{ __html: html }} />
  );
}

function ModeToggle({
  mode,
  onChange,
}: {
  mode: "preview" | "source";
  onChange: (mode: "preview" | "source") => void;
}) {
  const options: Array<{ value: "preview" | "source"; label: string; icon: React.ReactNode }> = [
    { value: "preview", label: "预览", icon: <Eye className="size-3" /> },
    { value: "source", label: "源码", icon: <Code2 className="size-3" /> },
  ];
  return (
    <div className="flex items-center gap-0.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          aria-pressed={mode === option.value}
          className={cn(
            "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors",
            mode === option.value
              ? "bg-[var(--color-accent)] text-[var(--color-accent-foreground)]"
              : "text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)]",
          )}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}
