export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { requireFeature } from "@/lib/core/features";
import { dbCapacityResponse } from "@/lib/core/http";
import {
  PUBLIC_NOTICE_ORIGIN_HEADER,
  PUBLIC_NOTICE_PREFLIGHT_HEADERS,
  buildPublicNoticeFeed,
  computeNoticeEtag,
  matchesEtag,
} from "@/lib/core/public-notice";

const CACHE_CONTROL = "public, max-age=300";

function respond(body: string | null, status: number, extra: Record<string, string>) {
  return new NextResponse(body, {
    status,
    headers: { ...PUBLIC_NOTICE_ORIGIN_HEADER, ...extra },
  });
}

function passthrough(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Cache-Control", "no-store");
  headers.delete("content-length");
  return new NextResponse(response.body, { status: response.status, headers });
}

export async function GET(request: Request) {
  const unavailable = requireFeature("announcement");
  if (unavailable) return passthrough(unavailable);

  try {
    const result = await buildPublicNoticeFeed();
    if (!result.ok) {
      // 响应文案保持中性，不向匿名调用方暴露内部设置项名称；具体原因只进服务端日志。
      console.error("[public/notices] 公开公告源不可用:", result.reason);
      return respond(JSON.stringify({ error: "公开公告源暂不可用" }), 503, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Retry-After": "3600",
      });
    }

    const etag = computeNoticeEtag(result.feed);
    const headers = { "Cache-Control": CACHE_CONTROL, ETag: etag };

    if (matchesEtag(request.headers.get("if-none-match"), etag)) {
      return respond(null, 304, headers);
    }

    return respond(JSON.stringify(result.feed), 200, {
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
    });
  } catch (err) {
    const capacity = dbCapacityResponse(err);
    if (capacity) return passthrough(capacity);
    console.error("[public/notices]", err);
    return respond(null, 500, { "Cache-Control": "no-store" });
  }
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      ...PUBLIC_NOTICE_PREFLIGHT_HEADERS,
      "Cache-Control": "no-store",
      "Access-Control-Max-Age": "86400",
    },
  });
}
