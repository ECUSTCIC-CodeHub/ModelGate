import { createHash } from "crypto";
import { gatewayDb } from "@/lib/core/db";
import { clampPublicLimit, getGatewaySettings } from "@/lib/core/settings";
import { toUtcIsoString } from "@/lib/core/http";
import { resolvePublicBaseUrl } from "@/lib/auth/oidc";

export type PublicNoticeItem = {
  id: string;
  title: string;
  date: string;
  url: string;
  summary: string;
};

export type PublicNoticeFeed = {
  items: PublicNoticeItem[];
  updatedAt: string;
};

type AnnouncementRow = {
  id: number;
  title: string;
  content: string;
  created_at: string;
};

const SUMMARY_LIMIT = 120;
const EPOCH_ISO = new Date(0).toISOString();

function toDate(value: string): string {
  return toUtcIsoString(value).slice(0, 10);
}

// 按码点截断（不会切开 emoji 代理对），总长含省略号不超过 limit。
function summarize(content: string, limit = SUMMARY_LIMIT): string {
  const flattened = content.replace(/\s+/g, " ").trim();
  const chars = Array.from(flattened);
  if (chars.length <= limit) return flattened;
  return `${chars.slice(0, limit - 1).join("")}…`;
}

// url 必须是对外可访问的绝对地址，因此强依赖 public_base_url；
// 未配置时宁可让接口显式失败，也不输出指向占位域名或反代内网地址的死链。
async function resolveOrigin(): Promise<string | null> {
  const resolved = await resolvePublicBaseUrl();
  return resolved.ok ? resolved.baseUrl : null;
}

export type BuildFeedResult =
  | { ok: true; feed: PublicNoticeFeed }
  | { ok: false; reason: "origin_unconfigured" };

export async function buildPublicNoticeFeed(): Promise<BuildFeedResult> {
  const settings = await getGatewaySettings();
  const [origin, rows] = await Promise.all([
    resolveOrigin(),
    gatewayDb.query<AnnouncementRow>(
      "SELECT id, title, content, created_at FROM announcements WHERE public_visible = 1 ORDER BY created_at DESC, id DESC LIMIT ?",
      [clampPublicLimit(settings.announcement_public_limit)],
    ),
  ]);

  if (!origin) return { ok: false, reason: "origin_unconfigured" };

  const items = rows.map((row) => ({
    id: String(row.id),
    title: row.title,
    date: toDate(row.created_at),
    url: `${origin}/notice/${row.id}`,
    summary: summarize(row.content),
  }));

  const updatedAt = rows.reduce((latest, row) => {
    const iso = toUtcIsoString(row.created_at);
    return iso > latest ? iso : latest;
  }, EPOCH_ISO);

  return { ok: true, feed: { items, updatedAt } };
}

// 哈希覆盖整个响应体（含 updatedAt 与 url），保证任何字段变化都会换 ETag。
export function computeNoticeEtag(feed: PublicNoticeFeed): string {
  const digest = createHash("sha256").update(JSON.stringify(feed)).digest("base64url");
  return `W/"${digest.slice(0, 32)}"`;
}

export function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const bare = etag.replace(/^W\//, "");
  return ifNoneMatch
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || part.replace(/^W\//, "") === bare);
}

// 公开源使用独立的 CORS 头，不受管理员 cors_enabled 开关影响：
// 公告本就是公开内容，跨域读它不需要额外授权。
export const PUBLIC_NOTICE_ORIGIN_HEADER = { "Access-Control-Allow-Origin": "*" } as const;

export const PUBLIC_NOTICE_PREFLIGHT_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "If-None-Match",
};
