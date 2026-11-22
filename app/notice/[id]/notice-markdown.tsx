"use client";

import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { MARKDOWN_PURIFY_CONFIG } from "@/lib/shared/utils";

// 渲染完成前用原文占位（纯文本，不解析 HTML），避免首屏空白。
export function NoticeMarkdown({ content }: { content: string }) {
  const [html, setHtml] = useState("");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const rendered = await marked.parse(content);
      if (!cancelled) setHtml(DOMPurify.sanitize(rendered, MARKDOWN_PURIFY_CONFIG));
    })();
    return () => {
      cancelled = true;
    };
  }, [content]);

  if (!html) return <p className="whitespace-pre-wrap break-words text-sm text-[var(--color-foreground)]">{content}</p>;

  return <div className="markdown-body break-words" dangerouslySetInnerHTML={{ __html: html }} />;
}
