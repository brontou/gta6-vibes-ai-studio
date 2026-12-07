import { NextResponse } from "next/server";
import { retrieveVideoFromStorage, storageConfigured } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Retrieve a previously stored video from external storage into the local
 * processing workspace (streamed to disk with progress). Used before FFmpeg
 * processing when the local copy was cleaned up.
 *  POST { videoId }
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { videoId?: string };
  if (!body.videoId) return NextResponse.json({ error: "Missing videoId" }, { status: 400 });
  if (!(await storageConfigured())) return NextResponse.json({ error: "External storage not configured" }, { status: 400 });

  const result = await retrieveVideoFromStorage(body.videoId);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 502 });
  return NextResponse.json({
    ok: true,
    path: result.path,
    fromCache: result.fromCache ?? false,
    message: result.fromCache ? "الملف كاين محلياً من قبل — بلا تحميل" : "تحمل من التخزين الخارجي للمعالجة المحلية ✅",
  });
}
