import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { publishShort, ytConnected } from "@/lib/youtubePublish";
import { buildAudiencePackage, enrichForPublish, isAudienceKey } from "@/lib/boost";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Isolated YouTube Shorts scheduler (experimental — tested from its own page).
 *
 *  GET  /api/scheduler          → queue + due list
 *  POST /api/scheduler
 *    { action: "schedule", clipId, at: ISO } → set scheduledAt
 *    { action: "cancel",   clipId }          → clear scheduledAt
 *    { action: "tick" }                      → publish everything that is due now
 */

interface TickResult {
  clipId: string;
  title: string;
  ok: boolean;
  url?: string;
  error?: string;
}

export async function GET() {
  const now = new Date();
  const queue = await db.clip.findMany({
    where: { scheduledAt: { not: null }, youtubeId: null },
    include: { video: { select: { filename: true } } },
    orderBy: { scheduledAt: "asc" },
  });
  return NextResponse.json({
    now: now.toISOString(),
    queue: queue.map((c) => ({
      id: c.id,
      title: c.title,
      video: c.video.filename,
      startSec: c.startSec,
      status: c.status,
      scheduledAt: c.scheduledAt,
      due: (c.scheduledAt as Date).getTime() <= now.getTime(),
      thumbPath: c.thumbPath,
    })),
  });
}

export async function POST(request: Request) {
  let body: { action?: string; clipId?: string; at?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "JSON ناقص" }, { status: 400 });
  }

  /* ── schedule / cancel ─────────────────────────────────────────────── */
  if (body.action === "schedule" || body.action === "cancel") {
    const clipId = body.clipId;
    if (!clipId) return NextResponse.json({ error: "clipId ناقص" }, { status: 400 });
    const clip = await db.clip.findUnique({ where: { id: clipId } });
    if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });
    if (clip.youtubeId) {
      return NextResponse.json({ error: "راه منشور قبل — ما كنحتاجش جدولة" }, { status: 409 });
    }

    if (body.action === "cancel") {
      await db.clip.update({ where: { id: clipId }, data: { scheduledAt: null } });
      return NextResponse.json({ ok: true, cancelled: true });
    }

    const at = body.at ? new Date(body.at) : null;
    if (!at || Number.isNaN(at.getTime())) {
      return NextResponse.json({ error: "التاريخ ماشي صحيح" }, { status: 400 });
    }
    if (at.getTime() < Date.now() - 60_000) {
      return NextResponse.json({ error: "الوقت لي اخترتي راه فات — اختار وقت جاي" }, { status: 400 });
    }
    const updated = await db.clip.update({ where: { id: clipId }, data: { scheduledAt: at } });
    return NextResponse.json({ ok: true, clip: updated });
  }

  /* ── tick: publish everything due ──────────────────────────────────── */
  if (body.action === "tick") {
    const now = new Date();
    const due = await db.clip.findMany({
      where: { scheduledAt: { not: null, lte: now }, youtubeId: null },
      include: { video: true },
      orderBy: { scheduledAt: "asc" },
    });
    const results: TickResult[] = [];

    if (due.length > 0) {
      const settings = await getSettings();
      if (!ytConnected(settings)) {
        return NextResponse.json(
          { error: "قناة يوتوب ماشي مربوطة — دخل الـ credentials فـ الإعدادات", processed: 0, results: [] },
          { status: 400 }
        );
      }
      for (const clip of due) {
        try {
          if (clip.status !== "approved") {
            await db.clip.update({ where: { id: clip.id }, data: { scheduledAt: null } });
            results.push({ clipId: clip.id, title: clip.title, ok: false, error: "ماشي approved — تلغات الجدولة" });
            continue;
          }
          // Same duplicate guard as the manual publish endpoint.
          const published = await db.clip.findFirst({
            where: {
              videoId: clip.videoId,
              youtubeId: { not: null },
              startSec: { gte: clip.startSec - 3, lte: clip.startSec + 3 },
            },
          });
          if (published) {
            await db.clip.update({ where: { id: clip.id }, data: { scheduledAt: null } });
            results.push({ clipId: clip.id, title: clip.title, ok: false, error: "منشور قبل (duplicate) — تلغات الجدولة" });
            continue;
          }

          // Boost-aware metadata: use stored tags capped at YouTube's 60-hashtag
          // rule (more than 60 → YouTube ignores ALL of them), and fill from
          // the boost engine when metadata is missing/weak.
          let tags: string[] = [];
          try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
          const weakMeta = !clip.title?.trim() || tags.filter((t) => !t.startsWith("#Shorts")).length < 3;
          let title = clip.title || "";
          let description = clip.description || "";
          if (weakMeta) {
            // Audience-aware fill (same rule as the publish route).
            const boost = isAudienceKey(clip.audience)
              ? buildAudiencePackage(clip, clip.audience, clip.video.filename)
              : enrichForPublish(clip, clip.video.filename);
            title = boost.title;
            description = boost.description;
            await db.clip.update({
              where: { id: clip.id },
              data: { title: boost.title, description: boost.description, hashtags: JSON.stringify(boost.hashtags) },
            });
          }
          if (!tags.includes("#Shorts")) tags.unshift("#Shorts");
          const descTags = tags.slice(0, 60);
          if (!descTags.includes("#Shorts")) descTags.unshift("#Shorts");

          const { youtubeId } = await publishShort(settings, {
            filePath: clip.path,
            title: title || "GTA 6 VIBES Short",
            description:
              `${description || title}\n\nFrom: ${clip.video.filename}\n` +
              descTags.join(" "),
            tags: tags.slice(0, 30).map((t) => t.replace(/^#/, "")),
            privacy: settings.ytPrivacy,
          });
          await db.clip.update({
            where: { id: clip.id },
            data: { youtubeId, publishedAt: new Date(), scheduledAt: null },
          });
          results.push({ clipId: clip.id, title: clip.title, ok: true, url: `https://www.youtube.com/shorts/${youtubeId}` });
        } catch (err) {
          const msg = (err as Error).message || "";
          // QUOTA-AWARE: daily upload cap hit → auto-reschedule this clip for
          // the next morning (09:15 local) instead of losing the schedule.
          if (msg.includes("exceeded the number of videos")) {
            const next = new Date();
            next.setDate(next.getDate() + 1);
            next.setHours(9, 15, 0, 0);
            await db.clip.update({
              where: { id: clip.id },
              data: { scheduledAt: next },
            }).catch(() => undefined);
            results.push({ clipId: clip.id, title: clip.title, ok: false, error: `حد يوتوب اليومي وصل — تلغى للبرمجة فـ ${next.toISOString()}` });
          } else {
            results.push({ clipId: clip.id, title: clip.title, ok: false, error: msg });
          }
        }
      }
    }

    return NextResponse.json({ ok: true, processed: due.length, results });
  }

  return NextResponse.json({ error: "action غير معروف (schedule | cancel | tick)" }, { status: 400 });
}
