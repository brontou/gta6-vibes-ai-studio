import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import fs from "fs";
import path from "path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const clip = await db.clip.findUnique({ where: { id } });
  if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });
  const storageRoot = fs.realpathSync(process.cwd() + "/storage");
  let real: string;
  try {
    real = fs.realpathSync(clip.path);
  } catch {
    return NextResponse.json({ error: "Clip file missing on disk" }, { status: 410 });
  }
  if (!real.startsWith(storageRoot)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const buf = fs.readFileSync(real);
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(buf.length),
      "Content-Disposition": `attachment; filename="GTA6Vibes_${path.basename(real)}"`,
    },
  });
}
