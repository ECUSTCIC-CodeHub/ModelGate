export const dynamic = "force-dynamic";

import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireFeature } from "@/lib/core/features";
import { gatewayDb } from "@/lib/core/db";
import { formatAnnouncementDate } from "@/lib/shared/utils";
import { NoticeMarkdown } from "./notice-markdown";

type Props = { params: Promise<{ id: string }> };

type NoticeRow = {
  id: number;
  title: string;
  content: string;
  created_at: string;
};

// generateMetadata 与页面正文共用同一次查询，避免同请求内重复打库。
const loadNotice = cache(async (idParam: string): Promise<NoticeRow | null> => {
  if (!/^\d{1,18}$/.test(idParam)) return null;
  const row = await gatewayDb.queryOne<NoticeRow>(
    "SELECT id, title, content, created_at FROM announcements WHERE id = ? AND public_visible = 1",
    [Number(idParam)],
  );
  return row ?? null;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const row = await loadNotice(id);
  if (!row) return { title: "公告不存在" };
  const flattened = row.content.replace(/\s+/g, " ").trim();
  return {
    title: `${row.title} - ModelGate`,
    description: Array.from(flattened).slice(0, 120).join(""),
  };
}

export default async function NoticePage({ params }: Props) {
  const unavailable = requireFeature("announcement");
  if (unavailable) notFound();

  const { id } = await params;
  const row = await loadNotice(id);
  if (!row) notFound();

  return (
    <main className="mx-auto min-h-dvh w-full max-w-3xl px-5 py-10">
      <article className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-[var(--shadow-inner-highlight)] sm:p-8">
        <header className="mb-6 border-b border-[var(--color-border)] pb-4">
          <h1 className="text-xl font-semibold text-[var(--color-foreground)] sm:text-2xl">{row.title}</h1>
          <p className="mt-2 text-xs text-[var(--color-foreground-muted)]">
            {formatAnnouncementDate(row.created_at, true)}
          </p>
        </header>
        <NoticeMarkdown content={row.content} />
      </article>
      <p className="mt-6 text-center text-sm text-[var(--color-foreground-muted)]">
        <Link href="/" className="underline underline-offset-4">
          返回首页
        </Link>
      </p>
    </main>
  );
}
