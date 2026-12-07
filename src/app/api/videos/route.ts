import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureStorageDirs, sha256File, UPLOADS_DIR, probeVideo } from "@/lib/ffmpeg";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";
import { pipeline } from "stream/promises";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  ensureStorageDirs();
  const videos = await db.video.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      clips: { select: { id: true, status: true, score: true } },
      jobs: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  return NextResponse.json({ videos });
}

export async function POST(request: Request) {
  ensureStorageDirs();
  try {
    const form = await request.formData();
    const file = form.get("file") as File | null;
    if (!file) return NextResponse.json({ error: "No file provided" }, { status: 400 });

    const safeName = (file.name || "video.mp4").replace(/[^\w.\- ]+/g, "_").slice(-120);
    const tmpPath = path.join(UPLOADS_DIR, `tmp_${randomUUID()}_${safeName}`);

    // Stream to disk — never buffer the whole video in RAM (large-file safe)
    let bytesWritten = 0;
    try {
      const out = fs.createWriteStream(tmpPath);
      // @ts-expect-error web ReadableStream -> node
      await pipeline(file.stream(), out);
      bytesWritten = fs.statSync(tmpPath).size;
    } catch {
      fs.existsSync(tmpPath) && fs.unlinkSync(tmpPath);
      return NextResponse.json({ error: "Upload failed while writing to disk" }, { status: 500 });
    }
    if (bytesWritten < 1024) {
      fs.unlinkSync(tmpPath);
      return NextResponse.json({ error: "File too small to be a video" }, { status: 400 });
    }

    // Duplicate detection by content hash
    const sha256 = await sha256File(tmpPath);
    const existing = await db.video.findUnique({ where: { sha256 } });
    if (existing) {
      fs.unlinkSync(tmpPath);
      return NextResponse.json(
        { error: "Duplicate video already imported", existingId: existing.id },
        { status: 409 }
      );
    }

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
    return NextResponse.json({ video }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
