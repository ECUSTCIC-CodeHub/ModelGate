export const dynamic = "force-dynamic";

import { z } from "zod";
import { gatewayDb } from "@/lib/core/db";
import { ensureWebUser } from "@/lib/auth/guards";
import { requireFeature } from "@/lib/core/features";
import { jsonError, jsonOk } from "@/lib/core/http";
import { readJsonBodyCapped } from "@/lib/core/request-body";

// 从请求日志重建一条历史对话：网关只记录用量与状态，不保存 messages，
// 所以这里按 (key_id, model_alias) 找出最近一次成功的请求，再汇总同一会话期间的用量。
// 取不到完整正文是常态（正文从未落库），用户能拿到的是「什么时候、用了哪个模型、花了多少」，
// 再由此重新发起一轮；不臆造回复内容。
const HISTORY_WINDOW = 10;

const replaySchema = z.object({
  key_id: z.number().int().positive().nullish(),
  model: z.string().max(256).optional(),
});

type LogRow = {
  id: number;
  model_alias: string | null;
  real_model: string | null;
  status_code: number;
  stream: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  latency_ms: number | null;
  first_token_latency_ms: number | null;
  error_message: string | null;
  created_at: string;
};

export async function POST(request: Request) {
  const unavailable = requireFeature("playground");
  if (unavailable) return unavailable;

  const guard = await ensureWebUser(request);
  if ("error" in guard) return guard.error;

  const body = await readJsonBodyCapped(request);
  if (!body.ok) return jsonError("请求体过大", 413);
  // 空请求体与非法 JSON 都是 data === null；这里只分成「完全没带 body」与「带了但解析不了」，
  // 不逐字节猜编码（chunked 传空体同样算没带），免得告错原因
  if (body.data === null) {
    return jsonError("请求体为空或不是合法 JSON，缺少 model 参数", 400);
  }
  const parsed = replaySchema.safeParse(body.data);
  if (!parsed.success) return jsonError("请求参数不正确", 400);

  const model = parsed.data.model?.trim() ?? "";
  if (!model) return jsonError("请选择要回放的模型", 400);

  const where = ["l.user_id = ?", "l.model_alias = ?"];
  const args: Array<string | number> = [guard.auth.user.id, model];
  const keyId = parsed.data.key_id ?? null;
  if (keyId !== null) {
    where.push("l.key_id = ?");
    args.push(keyId);
  }

  const rows = await gatewayDb.query<LogRow>(
    `SELECT l.id, l.model_alias, l.real_model, l.status_code, l.stream,
            l.prompt_tokens, l.completion_tokens, l.total_tokens,
            l.latency_ms, l.first_token_latency_ms, l.error_message, l.created_at
     FROM logs l
     WHERE ${where.join(" AND ")}
     ORDER BY l.id DESC
     LIMIT ?`,
    [...args, HISTORY_WINDOW],
  );

  if (rows.length === 0) return jsonError("没有找到该模型的历史请求，无法回放", 404);

  const latest = rows[0];
  const lastSuccess = rows.find((row) => row.status_code < 400) ?? null;

  return jsonOk({
    data: {
      latest: {
        id: latest.id,
        model_alias: latest.model_alias,
        real_model: latest.real_model,
        status_code: latest.status_code,
        stream: latest.stream === 1,
        prompt_tokens: latest.prompt_tokens,
        completion_tokens: latest.completion_tokens,
        total_tokens: latest.total_tokens,
        latency_ms: latest.latency_ms,
        first_token_latency_ms: latest.first_token_latency_ms,
        error_message: latest.error_message,
        created_at: latest.created_at,
      },
      last_success_id: lastSuccess?.id ?? null,
      history: rows.map((row) => ({
        id: row.id,
        status_code: row.status_code,
        total_tokens: row.total_tokens,
        latency_ms: row.latency_ms,
        created_at: row.created_at,
      })),
    },
  });
}
