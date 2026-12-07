import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  AUDIENCE_PACKS, applyAudience, applyAudienceToAll, audiencePackPreview,
  isAudienceKey,
} from "@/lib/boost";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Audience Targeting Studio API.
 *
 *  GET  /api/audience
 *    → both packs preview (sample title, hashtags, slots, UI styling)
 *      + how many clips are targeted with each pack
 *
 *  POST /api/audience
 *    { audience: "international" | "arabic", clipId }   → target ONE clip
 *    { audience: "international" | "arabic", all: true } → target every
 *      not-yet-published clip (published ones keep their YouTube metadata)
 */
export async function GET() {
  const counts = await db.clip.groupBy({ by: ["audience"], _count: { _all: true } });
  const countOf = (k: string | null) =>
    counts.find((c) => c.audience === k)?._count._all ?? 0;
  return NextResponse.json({
    packs: [
      { ...audiencePackPreview(AUDIENCE_PACKS.international), applied: countOf("international") },
      { ...audiencePackPreview(AUDIENCE_PACKS.arabic), applied: countOf("arabic") },
    ],
    untargeted: countOf(null),
    total: await db.clip.count(),
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { audience?: string; clipId?: string; all?: boolean };
    if (!isAudienceKey(body.audience)) {
      return NextResponse.json(
        { error: "الجمهور خاصو يكون international ولا arabic" },
        { status: 400 }
      );
    }
    if (body.clipId) {
      const res = await applyAudience(String(body.clipId), body.audience);
      return NextResponse.json({ applied: 1, total: 1, results: [res] });
    }
    const out = await applyAudienceToAll(body.audience, true);
    return NextResponse.json(out);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
