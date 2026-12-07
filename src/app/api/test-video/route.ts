import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { pipelineBusy } from "@/lib/pipeline";
import { ensureStorageDirs, generateTestVideo, UPLOADS_DIR, probeVideo, sha256File } from "@/lib/ffmpeg";
import path from "path";
import fs from "fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * MVP helper: generates a synthetic "gameplay" test video with FFmpeg and
 * imports it, so the full pipeline can be tested end-to-end with one click.
 */
export async function POST() {
  ensureStorageDirs();
  try {
    const filename = `gta6_test_gameplay_${Date.now() % 100000}.mp4`;
    const outPath = path.join(UPLOADS_DIR, filename);
    await generateTestVideo(outPath, 45);
    const sha256 = await sha256File(outPath);
    const existing = await db.video.findUnique({ where: { sha256 } });
    if (existing) return NextResponse.json({ video: existing });
    const probe = await probeVideo(outPath);
    const sizeMb = Math.round((fs.statSync(outPath).size / 1024 / 1024) * 10) / 10;
    const video = await db.video.create({
      data: {
        filename, path: outPath, sha256,
        durationSec: probe.durationSec, width: probe.width, height: probe.height,
        fps: probe.fps, sizeMb, status: "imported",
      },
    });
    return NextResponse.json({ video }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
