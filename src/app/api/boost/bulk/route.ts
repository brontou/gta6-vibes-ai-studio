import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { boostClip } from "@/lib/boost";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Boost every clip of a video (or all clips) that still has missing/weak metadata. */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { videoId?: string; force?: boolean };
    const clips = await db.clip.findMany({
      where: body.videoId ? { videoId: body.videoId } : {},
      select: { id: true },
      orderBy: { score: "desc" },
    });
    const results: Array<{ clipId: string; ok: boolean; virality?: number; title?: string; error?: string }> = [];
    for (const c of clips) {
      try {
        const b = await boostClip(c.id, { force: Boolean(body.force) });
        results.push({ clipId: c.id, ok: true, virality: b.virality, title: b.title });
      } catch (e) {
        results.push({ clipId: c.id, ok: false, error: (e as Error).message });
      }
    }
    return NextResponse.json({
      total: clips.length,
      boosted: results.filter((r) => r.ok).length,
      results,
    });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
