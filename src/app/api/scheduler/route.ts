import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { publishShort, ytConnected } from "@/lib/youtubePublish";
import { buildAudiencePackage, enrichForPublish, isAudienceKey } from "@/lib/boost";
import { autoScheduleAll, autoScheduleExtra } from "@/lib/autoschedule";
import { romanceTick, romanceConnected } from "@/lib/romance";
import { tipsTick, tipsConnected } from "@/lib/tips";
import { wildTick, wildConnected } from "@/lib/wild";
import { ensureClipFileForPublish, afterPublishCleanup } from "@/lib/tcse/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Isolated YouTube Shorts scheduler (experimental — tested from its own page).
 *
 *  GET  /api/scheduler          → queue + due list
 *  POST /api/scheduler
 *    { action: "schedule", clipId, at: ISO } → set scheduledAt
 *    { action: "cancel",   clipId }          → clear scheduledAt
 *    { action: "tick" }                      → publish everything that is due now (main channel)
 *    { action: "auto" }                      → sequential daily golden-slot scheduling
 *                                              for ALL channels + publish what is due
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
  let body: { action?: string; clipId?: string; at?: string; count?: number };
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

  /* ── tick: publish everything due (main channel) ───────────────────── */
  if (body.action === "tick") {
    const res = await mainTick();
    if (res.error) return NextResponse.json({ error: res.error, processed: 0, results: [] }, { status: 400 });
    return NextResponse.json({ ok: true, processed: res.processed, results: res.results });
  }

  /* ── auto: sequential daily scheduling for ALL channels + due publish ── */
  if (body.action === "auto") {
    const plan = await autoScheduleAll();
    const ticks: Record<string, unknown> = {};

    const settings = await getSettings();
    const wildConn = wildConnected(settings);
    if (ytConnected(settings)) {
      try { ticks.main = await mainTick(); } catch (e) { ticks.main = { error: (e as Error).message }; }
    }
    // Romance tick only when the romance-named channel is NOT serving WILD
    // (WILD publishes GTA shorts there via creds fallback).
    if (romanceConnected(settings) && !wildConn) {
      try { ticks.romance = await romanceTick(); } catch (e) { ticks.romance = { error: (e as Error).message }; }
    }
    if (tipsConnected(settings)) {
      try { ticks.tips = await tipsTick(); } catch (e) { ticks.tips = { error: (e as Error).message }; }
    }
    if (wildConn) {
      try { ticks.wild = await wildTick(); } catch (e) { ticks.wild = { error: (e as Error).message }; }
    }

    return NextResponse.json({
      ok: true,
      plan,
      published: Object.fromEntries(
        Object.entries(ticks).map(([k, v]) => {
          const t = v as { processed?: number; results?: TickResult[]; error?: string };
          return [k, t.error ? { error: t.error } : { published: (t.results ?? []).filter((r) => r.ok).map((r) => ({ title: r.title, url: r.url })) }];
        })
      ),
    });
  }

  /* ── schedule-extra: book `count` clips at "other" hourly-tier slots ── */
  if (body.action === "schedule-extra") {
    const res = await autoScheduleExtra(Number(body.count) || 7);
    return NextResponse.json({ ok: res.connected, plan: res });
  }

  /* ── publish-second: publish top approved clips NOW on channel #2 ──────
   *  The romance-named channel is owner-managed for universal content.
   *  Takes the best-scoring approved, NOT-scheduled main clips and uploads
   *  them immediately with the romance channel creds (no schedule change).
   */
  if (body.action === "publish-second") {
    const count = Math.max(1, Math.min(Number(body.count) || 3, 6));
    const settings = await getSettings();
    const { romanceCreds, romanceConnected: rc } = await import("@/lib/romance");
    if (!rc(settings)) {
      return NextResponse.json({ error: "القناة الثانية ماشي مربوطة" }, { status: 400 });
    }
    const clips = await db.clip.findMany({
      where: { status: "approved", youtubeId: null, scheduledAt: null },
      include: { video: { select: { filename: true } } },
      orderBy: { score: "desc" },
      take: count,
    });
    if (clips.length === 0) {
      return NextResponse.json({ error: "ماكاينش كليبات approved واجدين" }, { status: 404 });
    }
    const results: TickResult[] = [];
    const { KOFI_LINE } = await import("@/lib/boost");
    for (const clip of clips) {
      try {
        let tags: string[] = [];
        try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
        const weakMeta = !clip.title?.trim() || tags.filter((t) => !t.startsWith("#Shorts")).length < 3;
        let title = clip.title || "";
        let description = clip.description || "";
        if (weakMeta) {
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
        const { publishShortCreds } = await import("@/lib/youtubePublish");
        const { youtubeId } = await publishShortCreds(romanceCreds(settings), {
          filePath: (await ensureClipFileForPublish("main", clip.id)).path,
          title: title || "GTA 6 VIBES Short",
          description:
            `${description || title}\n\nFrom: ${clip.video.filename}\n` +
            `${KOFI_LINE}\n\n${descTags.join(" ")}`,
          tags: tags.slice(0, 30).map((t) => t.replace(/^#/, "")),
          privacy: settings.romanceYtPrivacy,
        });
        await db.clip.update({
          where: { id: clip.id },
          data: { youtubeId, publishedAt: new Date(), scheduledAt: null },
        });
        await afterPublishCleanup("main", clip.id);
        results.push({ clipId: clip.id, title, ok: true, url: `https://www.youtube.com/shorts/${youtubeId}` });
      } catch (err) {
        results.push({ clipId: clip.id, title: clip.title, ok: false, error: (err as Error).message?.slice(0, 200) });
      }
    }
    return NextResponse.json({
      ok: results.some((r) => r.ok),
      channel: "الثانية (romance-named, WILD-managed)",
      published: results.filter((r) => r.ok).map((r) => ({ title: r.title, url: r.url })),
      failed: results.filter((r) => !r.ok).map((r) => ({ title: r.title, error: r.error })),
    });
  }

  /* ── publish-main: publish top approved clips NOW on the MAIN channel ──
   *  "نشر دبا شي 7 شورت ف القناة الأساسية" — immediate upload of the
   *  best-scoring approved, NOT-scheduled clips via the main ytCreds.
   *  Remaining approved clips stay unscheduled for "auto" golden-slot booking.
   */
  if (body.action === "publish-main") {
    const count = Math.max(1, Math.min(Number(body.count) || 7, 10));
    const settings = await getSettings();
    if (!ytConnected(settings)) {
      return NextResponse.json({ error: "القناة الأساسية ماشي مربوطة" }, { status: 400 });
    }
    const clips = await db.clip.findMany({
      where: { status: "approved", youtubeId: null, scheduledAt: null },
      include: { video: { select: { filename: true } } },
      orderBy: { score: "desc" },
      take: count,
    });
    if (clips.length === 0) {
      return NextResponse.json({ error: "ماكاينش كليبات approved واجدين" }, { status: 404 });
    }
    const results: TickResult[] = [];
    const { KOFI_LINE } = await import("@/lib/boost");
    for (const clip of clips) {
      try {
        // Duplicate guard (same as mainTick).
        const dup = await db.clip.findFirst({
          where: {
            videoId: clip.videoId,
            youtubeId: { not: null },
            startSec: { gte: clip.startSec - 3, lte: clip.startSec + 3 },
          },
        });
        if (dup) {
          results.push({ clipId: clip.id, title: clip.title, ok: false, error: "منشور قبل (duplicate)" });
          continue;
        }
        let tags: string[] = [];
        try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
        const weakMeta = !clip.title?.trim() || tags.filter((t) => !t.startsWith("#Shorts")).length < 3;
        let title = clip.title || "";
        let description = clip.description || "";
        if (weakMeta) {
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
        const { publishShort } = await import("@/lib/youtubePublish");
        const { youtubeId } = await publishShort(settings, {
          filePath: (await ensureClipFileForPublish("main", clip.id)).path,
          title: title || "GTA 6 VIBES Short",
          description:
            `${description || title}\n\nFrom: ${clip.video.filename}\n` +
            `${KOFI_LINE}\n\n${descTags.join(" ")}`,
          tags: tags.slice(0, 30).map((t) => t.replace(/^#/, "")),
          privacy: settings.ytPrivacy,
        });
        await db.clip.update({
          where: { id: clip.id },
          data: { youtubeId, publishedAt: new Date(), scheduledAt: null },
        });
        await afterPublishCleanup("main", clip.id);
        results.push({ clipId: clip.id, title, ok: true, url: `https://www.youtube.com/shorts/${youtubeId}` });
      } catch (err) {
        results.push({ clipId: clip.id, title: clip.title, ok: false, error: (err as Error).message?.slice(0, 200) });
      }
    }
    return NextResponse.json({
      ok: results.some((r) => r.ok),
      channel: "الأساسية",
      published: results.filter((r) => r.ok).map((r) => ({ title: r.title, url: r.url })),
      failed: results.filter((r) => !r.ok).map((r) => ({ title: r.title, error: r.error })),
      remainingApproved: await db.clip.count({ where: { status: "approved", youtubeId: null, scheduledAt: null } }),
    });
  }

  /* ── publish-wild-main: publish pending WILD clips NOW on the MAIN channel ──
   *  WILD clips were cut from fresh VODs (fun/insane moments, score ≥ minScore).
   *  Main channel is the general-audience channel, so they fit there.
   *  Metadata: MSA Arabic + English only (per user instruction).
   */
  if (body.action === "publish-wild-main") {
    const count = Math.max(1, Math.min(Number(body.count) || 4, 10));
    const settings = await getSettings();
    if (!ytConnected(settings)) {
      return NextResponse.json({ error: "القناة الأساسية ماشي مربوطة" }, { status: 400 });
    }
    const wildClips = (await db.wildClip.findMany({
      where: { youtubeId: null },
      orderBy: { score: "desc" },
      take: count * 3,
    })).filter((wc) => wc.path && wc.path.length > 0).slice(0, count);
    if (wildClips.length === 0) {
      return NextResponse.json({ error: "ماكاينش كليبات WILD واجدين" }, { status: 404 });
    }
    const results: TickResult[] = [];
    const { KOFI_LINE } = await import("@/lib/boost");
    const { publishShort } = await import("@/lib/youtubePublish");
    for (const wc of wildClips) {
      try {
        // Duplicate guard: never publish the same wild clip twice.
        const dup = await db.wildClip.findFirst({ where: { videoId: wc.videoId, youtubeId: { not: null }, startSec: { gte: wc.startSec - 3, lte: wc.startSec + 3 } } });
        if (dup) { results.push({ clipId: wc.id, title: wc.title, ok: false, error: "منشور قبل (duplicate)" }); continue; }
        let tags: string[] = [];
        try { tags = JSON.parse(wc.hashtags || "[]"); } catch { /* ignore */ }
        const title = wc.title?.trim() || "لحظة مذهلة لا تُنسى 💥 | Watch Till The End";
        const descTags = tags.filter((t) => t.startsWith("#")).slice(0, 59);
        if (!descTags.includes("#Shorts")) descTags.unshift("#Shorts");
        const description =
          `${wc.description?.trim() || title}\n\nفيديو جديد كل يوم — اشترك الآن حتى لا يفوتك شيء 👀🔥\n` +
          `${KOFI_LINE}\n\n${descTags.join(" ")}`;
        const { youtubeId } = await publishShort(settings, {
          filePath: (await ensureClipFileForPublish("wild", wc.id)).path,
          title,
          description,
          tags: descTags.slice(0, 30).map((t) => t.replace(/^#/, "")),
          privacy: settings.ytPrivacy,
        });
        await db.wildClip.update({ where: { id: wc.id }, data: { youtubeId, publishedAt: new Date(), status: "approved" } });
        await afterPublishCleanup("wild", wc.id);
        results.push({ clipId: wc.id, title, ok: true, url: `https://www.youtube.com/shorts/${youtubeId}` });
      } catch (err) {
        results.push({ clipId: wc.id, title: wc.title, ok: false, error: (err as Error).message?.slice(0, 200) });
      }
    }
    return NextResponse.json({
      ok: results.some((r) => r.ok),
      channel: "الأساسية (WILD)",
      published: results.filter((r) => r.ok).map((r) => ({ title: r.title, url: r.url })),
      failed: results.filter((r) => !r.ok).map((r) => ({ title: r.title, error: r.error })),
    });
  }

  /* ── retitle: update titles of already-published videos (main channel) ──
   *  { action: "retitle", items: [{ id: "ytVideoId", title: "..." }] }
   *  Also mirrors the new title into the matching Clip row (youtubeId match).
   */
  if (body.action === "retitle") {
    const settings = await getSettings();
    if (!ytConnected(settings)) {
      return NextResponse.json({ error: "القناة الأساسية ماشي مربوطة" }, { status: 400 });
    }
    const items = (body as unknown as { items?: { id: string; title: string }[] }).items ?? [];
    if (items.length === 0) return NextResponse.json({ error: "items ناقص" }, { status: 400 });
    const { updateVideoTitle } = await import("@/lib/youtubePublish");
    const results: { id: string; ok: boolean; error?: string }[] = [];
    for (const it of items) {
      try {
        await updateVideoTitle(settings, it.id, it.title);
        await db.clip.updateMany({ where: { youtubeId: it.id }, data: { title: it.title } });
        results.push({ id: it.id, ok: true });
      } catch (err) {
        results.push({ id: it.id, ok: false, error: (err as Error).message?.slice(0, 150) });
      }
    }
    return NextResponse.json({ ok: results.every((r) => r.ok), results });
  }

  return NextResponse.json({ error: "action غير معروف (schedule | cancel | tick | auto | publish-main | publish-second | retitle)" }, { status: 400 });
}

/* ── main channel tick (extracted so "auto" can reuse it) ─────────────── */
async function mainTick(): Promise<{ processed: number; results: TickResult[]; error?: string }> {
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
      return { processed: 0, results: [], error: "قناة يوتوب ماشي مربوطة — دخل الـ credentials فـ الإعدادات" };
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
          filePath: (await ensureClipFileForPublish("main", clip.id)).path,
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
        await afterPublishCleanup("main", clip.id);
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

  return { processed: due.length, results };
}
