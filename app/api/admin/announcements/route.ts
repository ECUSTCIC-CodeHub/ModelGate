export const dynamic = "force-dynamic";

import { z } from "zod";
import { requireFeature } from "@/lib/core/features";
import { ensureAdmin, ensureAdminWeb } from "@/lib/auth/guards";
import { jsonError, jsonOk } from "@/lib/core/http";
import { readJsonBodyCapped } from "@/lib/core/request-body";
import { gatewayDb } from "@/lib/core/db";
import { notifyAnnouncementAsync } from "@/lib/core/email";

const createSchema = z.object({
  title: z.string().min(1).max(255),
  content: z.string().min(1).max(10000),
  pinned: z.boolean().optional(),
  notify_email: z.boolean().optional(),
  public_visible: z.boolean().optional(),
});

export async function GET(request: Request) {
  const unavailable = requireFeature("announcement");
  if (unavailable) return unavailable;

  const guard = await ensureAdmin(request);
  if ("error" in guard) return guard.error;

  const rows = await gatewayDb.query<{
    id: number;
    title: string;
    content: string;
    pinned: number;
    public_visible: number;
    created_at: string;
  }>("SELECT id, title, content, pinned, public_visible, created_at FROM announcements ORDER BY pinned DESC, created_at DESC");

  return jsonOk({ message: "公告列表获取成功。", data: rows });
}

export async function POST(request: Request) {
  const unavailable = requireFeature("announcement");
  if (unavailable) return unavailable;

  const guard = await ensureAdminWeb(request);
  if ("error" in guard) return guard.error;

  const body = await readJsonBodyCapped(request);
  if (!body.ok) return jsonError("请求体过大", 413);
  const parsed = createSchema.safeParse(body.data);
  if (!parsed.success) return jsonError("请求参数不正确", 400);

  const { title, content, pinned } = parsed.data;
  const result = await gatewayDb.execute(
    "INSERT INTO announcements (title, content, pinned, public_visible) VALUES (?, ?, ?, ?)",
    [title, content, pinned ? 1 : 0, parsed.data.public_visible ? 1 : 0],
  );

  const row = (await gatewayDb.queryOne<{
    id: number;
    title: string;
    content: string;
    pinned: number;
    public_visible: number;
    created_at: string;
  }>("SELECT id, title, content, pinned, public_visible, created_at FROM announcements WHERE id = ?", [result.lastInsertRowid]))!;

  const emailTriggered = parsed.data.notify_email === true;
  if (emailTriggered) {
    notifyAnnouncementAsync(row.title, row.content, row.id);
  }

  return jsonOk({
    message: emailTriggered ? "公告创建成功，邮件通知将在后台发送。" : "公告创建成功。",
    data: row,
  }, 201);
}
