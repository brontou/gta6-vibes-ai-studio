import { NextResponse } from "next/server";
import { boostClip } from "@/lib/boost";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Boost a single clip: hook title + niche hashtags + virality score + best publish slot. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    let force = false;
    try {
      const body = (await request.json()) as { force?: boolean };
      force = Boolean(body?.force);
    } catch { /* empty body ok */ }
    const boost = await boostClip(id, { force });
    return NextResponse.json({ boost });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
