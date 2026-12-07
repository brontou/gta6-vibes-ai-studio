import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import fs from "fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const ALLOWED_STATUSES = ["pending", "approved", "rejected"];

export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const clip = await db.clip.findUnique({ where: { id }, include: { video: true } });
  if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });
  return NextResponse.json({ clip });
}

export async function PATCH(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const body = await request.json().catch(() => ({}));
  const { status, title, description, hashtags } = body as {
    status?: string; title?: string; description?: string; hashtags?: string[];
  };
  const data: Record<string, unknown> = {};
  if (status) {
    if (!ALLOWED_STATUSES.includes(status)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    data.status = status;
  }
  if (typeof title === "string") data.title = title.slice(0, 100);
  if (typeof description === "string") data.description = description.slice(0, 500);
  if (Array.isArray(hashtags)) data.hashtags = JSON.stringify(hashtags.slice(0, 10));
  const clip = await db.clip.update({ where: { id }, data }).catch(() => null);
  if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });
  return NextResponse.json({ clip });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const clip = await db.clip.findUnique({ where: { id } });
  if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });
  const storageRoot = fs.realpathSync(process.cwd() + "/storage");
  for (const p of [clip.path, clip.thumbPath]) {
    try {
      const real = fs.realpathSync(p);
      if (real.startsWith(storageRoot)) fs.unlinkSync(real);
    } catch { /* gone */ }
  }
  await db.clip.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
