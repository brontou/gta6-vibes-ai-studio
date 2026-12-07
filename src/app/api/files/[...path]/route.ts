import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serves media files (frames, thumbnails, clips) from the storage dir.
 * Path traversal is blocked: the resolved path must stay inside storage.
 */
type Ctx = { params: Promise<{ path: string[] }> };

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export async function GET(_req: Request, ctx: Ctx) {
  const { path: parts } = await ctx.params;
  const rel = parts.join("/");
  const storageRoot = fs.realpathSync(process.env.STORAGE_ROOT || process.cwd() + "/storage");
  const target = path.join(storageRoot, rel);
  if (!target.startsWith(storageRoot + path.sep)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  let real: string;
  try {
    real = fs.realpathSync(target);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!real.startsWith(storageRoot)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const ext = path.extname(real).toLowerCase();
  const mime = MIME[ext] ?? "application/octet-stream";
  const buf = fs.readFileSync(real);
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(buf.length),
      "Cache-Control": "public, max-age=60",
    },
  });
}
