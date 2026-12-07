import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureStorageDirs, sha256File, UPLOADS_DIR, probeVideo } from "@/lib/ffmpeg";
import path from "path";
import fs from "fs";
import { pipeline } from "stream/promises";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Chunked upload — the preview proxy cuts large single POST bodies and
 * returns an HTML error page (the "Unexpected token in JSON" the user saw).
 * The browser slices the file into ~3 MB chunks and POSTs them one by one;
 * we append each chunk to the same file on disk, then finalize.
 *
 *  POST /api/videos/chunk?id=<uploadId>&i=<chunkIndex>&name=<filename>   (raw body = chunk)
 *  POST /api/videos/chunk?id=<uploadId>&finish=1&name=<filename>         (finalize -> Video record)
 */

const MAX_NAME = 120;
const MAX_TOTAL_MB = 20 * 1024; // 20 GB safety cap

function safeName(raw: string | null): string {
  return (raw || "video.mp4").replace(/[^\w.\- ]+/g, "_").slice(-MAX_NAME);
}

function partPath(id: string): string {
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(id)) throw new Error("bad upload id");
  return path.join(UPLOADS_DIR, `chunk_${id}.bin`);
}

async function finalize(id: string, name: string) {
  const tmpPath = partPath(id);
  if (!fs.existsSync(tmpPath)) {
    return NextResponse.json({ error: "Upload session not found — restart the upload" }, { status: 404 });
  }
  const bytesWritten = fs.statSync(tmpPath).size;
  if (bytesWritten < 1024) {
    fs.unlinkSync(tmpPath);
    return NextResponse.json({ error: "الملف صغير بزاف باش يكون فيديو" }, { status: 400 });
  }

  const sha256 = await sha256File(tmpPath);
  const existing = await db.video.findUnique({ where: { sha256 } });
  if (existing) {
    fs.unlinkSync(tmpPath);
    return NextResponse.json({ error: "هاد الفيديو راه موجود قبل (duplicate)", existingId: existing.id }, { status: 409 });
  }

  let probe;
  try {
    probe = await probeVideo(tmpPath);
  } catch {
    fs.unlinkSync(tmpPath);
    return NextResponse.json({ error: "الملف ماشي فيديو صحيح (ffprobe فشل)" }, { status: 400 });
  }

  const finalPath = path.join(UPLOADS_DIR, `${sha256.slice(0, 12)}_${name}`);
  fs.renameSync(tmpPath, finalPath);

  const video = await db.video.create({
    data: {
      filename: name,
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
}

export async function POST(request: Request) {
  ensureStorageDirs();
  try {
    const url = new URL(request.url);
    const id = url.searchParams.get("id") ?? "";
    const name = safeName(url.searchParams.get("name"));

    if (url.searchParams.get("finish")) {
      return await finalize(id, name);
    }

    // chunk write — stream raw body to disk, appended in order
    const target = partPath(id);
    let bytesWritten = 0;
    try {
      const out = fs.createWriteStream(target, { flags: "a" });
      // @ts-expect-error web ReadableStream -> node
      await pipeline(request.body, out);
      bytesWritten = out.bytesWritten;
    } catch {
      return NextResponse.json({ error: "فشل كتابة الشونك على الديسك" }, { status: 500 });
    }
    if (bytesWritten === 0) {
      return NextResponse.json({ error: "chunk is empty" }, { status: 400 });
    }
    if (fs.statSync(target).size > MAX_TOTAL_MB * 1024 * 1024) {
      fs.unlinkSync(target);
      return NextResponse.json({ error: "الملف كبير بزاف (الحد 20GB)" }, { status: 413 });
    }
    return NextResponse.json({ ok: true, received: bytesWritten });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

// abort / cleanup a failed session
export async function DELETE(request: Request) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  try {
    const target = partPath(id);
    if (fs.existsSync(target)) fs.unlinkSync(target);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
}
