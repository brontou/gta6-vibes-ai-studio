/**
 * CROSS-PLATFORM PACK — one clip → ready-to-paste metadata for TikTok,
 * Instagram Reels, X/Twitter and Facebook, generated from the Boost v2 pool.
 *
 * GET /api/clips/[id]/crosspost → JSON pack (bilingual titles, platform
 * captions with correct limits, hashtag pool split by platform caps).
 */

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { buildHashtagPool, YOUTUBE_HASHTAG_CAP } from "@/lib/boost";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TIKTOK_CAPTION_MAX = 2200;
const REELS_CAPTION_MAX = 2200;
const X_TEXT_MAX = 280;

/** Cross-post pack for one clip. */
export async function GET(_r: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const clip = await db.clip.findUnique({ where: { id }, include: { video: { select: { filename: true } } } });
    if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });

    const pool: string[] = (() => {
      try { return JSON.parse(clip.hashtags || "[]"); } catch { return []; }
    })();
    const tags = pool.length >= 100 ? pool : buildHashtagPool();
    const title = clip.title || "GTA 6 Short";
    const [arTitle, enTitle] = title.includes("|") ? title.split("|").map((s) => s.trim()) : [title, "GTA 6 Moment"];

    // TikTok: caption limit 2200, hashtags inline (top 100 keeps it readable)
    const tiktokTags = tags.slice(0, 100).join(" ");
    const tiktok = {
      title: arTitle,
      caption: `${arTitle} 🎮 ${enTitle}\n\n☕ https://ko-fi.com/brontou\n\n${tiktokTags}`.slice(0, TIKTOK_CAPTION_MAX),
      hashtags: tags.slice(0, 100),
    };

    // Instagram Reels: caption 2200, hashtags in first comment style (top 60)
    const reelsTags = tags.slice(0, 60).join(" ");
    const instagram = {
      title: arTitle,
      caption: `${arTitle} 🎮✨\n\n☕ دعم القناة: https://ko-fi.com/brontou\n.\n.\n${reelsTags}`.slice(0, REELS_CAPTION_MAX),
      hashtags: tags.slice(0, 60),
    };

    // X/Twitter: 280 chars — hook + 6 tags only
    const xText = `${arTitle} 🎮 ${enTitle}\n\n${tags.slice(0, 6).join(" ")}`.slice(0, X_TEXT_MAX);
    const x = { text: xText, hashtags: tags.slice(0, 6) };

    // Facebook: title + first 30 tags
    const facebook = {
      title: `${arTitle} | ${enTitle}`,
      description: `${title}\n\n☕ دعم القناة: https://ko-fi.com/brontou\n\n${tags.slice(0, 30).join(" ")}`,
    };

    return NextResponse.json({
      clip: { id: clip.id, video: clip.video.filename, startSec: clip.startSec, endSec: clip.endSec, score: clip.score, youtubeId: clip.youtubeId },
      poolSize: tags.length,
      youtube: { hashtagCap: YOUTUBE_HASHTAG_CAP, note: "YouTube يهضر غير على أول 60 هاشتاغ — الباقي كيتخزن هنا ل منصات أخرى" },
      tiktok, instagram, x, facebook,
      download: `/api/clips/${clip.id}/crosspost`,
    });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
