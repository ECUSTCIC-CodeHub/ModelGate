export const dynamic = "force-dynamic";

import { z } from "zod";
import { ensureWebUser } from "@/lib/auth/guards";
import { requireFeature } from "@/lib/core/features";
import { readJsonBodyCapped } from "@/lib/core/request-body";
import {
  playgroundKeyPayload,
  playgroundNoKeyResponse,
  resolvePlaygroundKey,
} from "@/lib/gateway/playground";
import { jsonError, jsonOk } from "@/lib/core/http";

const sessionSchema = z.object({
  preferred_key_id: z.number().int().positive().nullish(),
  busy_keys: z.array(z.string().max(128)).max(20).optional(),
});

// 试跑令牌只换不签发：把用户自己的密钥挑一枚交给浏览器，由浏览器直连网关。
// 这里仍然是 Web 会话鉴权（不接受 API Key），避免「用 key 换 key」把账号级能力扩出去。
export async function POST(request: Request) {
  const unavailable = requireFeature("playground");
  if (unavailable) return unavailable;

  const guard = await ensureWebUser(request);
  if ("error" in guard) return guard.error;

  const body = await readJsonBodyCapped(request);
  if (!body.ok) return jsonError("请求体过大", 413);
  const parsed = sessionSchema.safeParse(body.data ?? {});
  // 参数不合法与「账号没有密钥」是两回事：混成 409 会让用户以为该去密钥管理页建新密钥
  if (!parsed.success) return jsonError("请求参数不正确", 400);

  const pick = await resolvePlaygroundKey(
    guard.auth.user,
    parsed.data.preferred_key_id ?? null,
    parsed.data.busy_keys ?? [],
  );
  if (!pick) return playgroundNoKeyResponse();

  return jsonOk({ data: playgroundKeyPayload(pick) });
}
