import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureStorageDirs, sha256File, UPLOADS_DIR, probeVideo } from "@/lib/ffmpeg";
import { storageConfigured, uploadVideoToStorage } from "@/lib/storage";
import { getSettings } from "@/lib/settings";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";
import { pipeline } from "stream/promises";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DIRECT CLOUD UPLOAD — cloud-first import flow.
 *
 * POST /api/storage/direct-upload?name=<filename>
 *   Body: raw file bytes (application/octet-stream, streamed to disk)
 *
 * Flow:  browser → server (streamed to disk, never buffered in RAM)
 *        → sha256 dedup → ffprobe → Video row
 *        → multipart upload to Filebase with verification (HeadObject + size)
 *        → local copy removed ONLY after the cloud copy is verified
 *          (per settings.storageDeleteLocalAfterUpload)
 *
 * "Fetch & analyze later": when the pipeline runs (POST /api/videos/{id}),
 * ensureLocalVideo() transparently streams the source back from Filebase.
 *
 * Graceful degradation: if Filebase is not configured or the upload fails,
 * the video is still imported locally with cloud:{ok:false,...} so nothing
 * is ever lost.
 */
export async function POST(request: Request) {
  ensureStorageDirs();
  const url = new URL(request.url);
  const safeName = (url.searchParams.get("name") || "video.mp4")
    .replace(/[^\w.\- ]+/g, "_")
    .slice(-120);

  if (!request.body) {
    return NextResponse.json({ error: "No file body — send the raw bytes" }, { status: 400 });
  }

  const tmpPath = path.join(UPLOADS_DIR, `tmp_${randomUUID()}_${safeName}`);
  try {
    // ── 1. Stream browser → disk ──────────────────────────────────────
    try {
      const out = fs.createWriteStream(tmpPath);
      // @ts-expect-error web ReadableStream -> node stream
      await pipeline(request.body, out);
    } catch {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      return NextResponse.json({ error: "Upload failed while writing to disk" }, { status: 500 });
    }
    const bytesWritten = fs.statSync(tmpPath).size;
    if (bytesWritten < 1024) {
      fs.unlinkSync(tmpPath);
      return NextResponse.json({ error: "File too small to be a video" }, { status: 400 });
    }

    // ── 2. Dedup by content hash ──────────────────────────────────────
    const sha256 = await sha256File(tmpPath);
    const existing = await db.video.findUnique({ where: { sha256 } });
    if (existing) {
      fs.unlinkSync(tmpPath);
      return NextResponse.json(
        { error: "Duplicate video already imported", existingId: existing.id },
        { status: 409 }
      );
    }

    // ── 3. Validate ───────────────────────────────────────────────────
    let probe;
    try {
      probe = await probeVideo(tmpPath);
    } catch {
      fs.unlinkSync(tmpPath);
      return NextResponse.json({ error: "File is not a valid video (ffprobe failed)" }, { status: 400 });
    }

    const finalPath = path.join(UPLOADS_DIR, `${sha256.slice(0, 12)}_${safeName}`);
    fs.renameSync(tmpPath, finalPath);

    const video = await db.video.create({
      data: {
        filename: safeName,
        path: finalPath,
        sha256,
        durationSec: probe.durationSec,
        width: probe.width,
        height: probe.height,
        fps: probe.fps,
        sizeMb: Math.round((bytesWritten / 1024 / 1024) * 10) / 10,
        status: "imported",
      },
    });

    // ── 4. Cloud-first: upload to Filebase NOW and verify ─────────────
    // Sync on purpose: when the response lands, the cloud copy is either
    // verified (local may be removed) or failed (local kept — never lost).
    interface CloudResult { ok: boolean; key?: string; verified?: boolean; error?: string; reason?: string }
    let cloud: CloudResult = { ok: false, reason: "not-configured" };
    const settings = await getSettings();
    if (await storageConfigured()) {
      cloud = await uploadVideoToStorage(video.id, {
        deleteLocalAfter: settings.storageDeleteLocalAfterUpload,
      });
    }

    const fresh = await db.video.findUnique({ where: { id: video.id } });
    return NextResponse.json({ video: fresh ?? video, cloud, deleteLocal: settings.storageDeleteLocalAfterUpload }, { status: 201 });
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
