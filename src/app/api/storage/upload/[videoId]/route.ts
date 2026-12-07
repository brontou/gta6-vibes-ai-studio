import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { storageConfigured, queueStorageUpload, uploadVideoToStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Upload a source video to external storage (Filebase).
 *  POST { videoId, wait?: boolean }
 *  - default: background multipart upload, returns 202 immediately
 *  - wait: true → awaited upload (used by tests / small files)
 * Manual retry is always allowed even if auto-upload is off.
 */
export async function POST(request: Request, { params }: { params: Promise<{ videoId: string }> }) {
  const { videoId } = await params;
  const body = (await request.json().catch(() => ({}))) as { wait?: boolean };
  if (!(await storageConfigured())) return NextResponse.json({ error: "External storage not configured — add FILEBASE credentials in Settings or .env" }, { status: 400 });

  const video = await db.video.findUnique({ where: { id: videoId } });
  if (!video) return NextResponse.json({ error: "Video not found" }, { status: 404 });
  if (!video.path) return NextResponse.json({ error: "Local file missing — retrieve it from storage first" }, { status: 409 });

  const settings = await getSettings();
  const deleteLocal = body.wait === true ? false : settings.storageDeleteLocalAfterUpload;

  if (body.wait === true) {
    const result = await uploadVideoToStorage(videoId, { deleteLocalAfter: false });
    return NextResponse.json(result, { status: result.ok ? 200 : 500 });
  }
  queueStorageUpload(videoId, deleteLocal);
  return NextResponse.json({ queued: true, videoId, deleteLocalAfter: deleteLocal }, { status: 202 });
}
