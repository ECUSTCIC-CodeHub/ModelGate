export const dynamic = "force-dynamic";

import { ensureWebUser } from "@/lib/auth/guards";
import { requireFeature } from "@/lib/core/features";
import { jsonOk } from "@/lib/core/http";
import { normalizePlaygroundUserAgent, resolvePlaygroundPreflight } from "@/lib/gateway/playground";

export async function GET(request: Request) {
  const unavailable = requireFeature("playground");
  if (unavailable) return unavailable;

  const guard = await ensureWebUser(request);
  if ("error" in guard) return guard.error;

  const result = await resolvePlaygroundPreflight(
    guard.auth.user,
    normalizePlaygroundUserAgent(request.headers.get("user-agent")),
  );
  return jsonOk(result);
}