import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { publishShort, ytConnected } from "@/lib/youtubePublish";
import { buildAudiencePackage, enrichForPublish, isAudienceKey, KOFI_LINE } from "@/lib/boost";
import { ensureClipFileForPublish, afterPublishCleanup } from "@/lib/tcse/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Publish an approved clip to the connected YouTube channel as a Short. */
export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const clip = await db.clip.findUnique({ where: { id }, include: { video: true } });
    if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });
    if (clip.status !== "approved") {
      return NextResponse.json({ error: "الـ Short خاصو يكون approved قبل النشر" }, { status: 400 });
    }
    if (clip.youtubeId) {
      return NextResponse.json({ error: "راه منشور قبل", youtubeId: clip.youtubeId }, { status: 409 });
    }

    // Duplicate-content guard: another clip of the same video starting within
    // ±3s was already published — prevents accidental double posts after
    // re-analysis or forgotten approvals.
    const published = await db.clip.findFirst({
      where: {
        videoId: clip.videoId,
        youtubeId: { not: null },
        startSec: { gte: clip.startSec - 3, lte: clip.startSec + 3 },
      },
    });
    if (published) {
      return NextResponse.json(
        { error: "هاد المقطع راه منشور قبل (نفس الفيديو ونفس اللحظة)", existingYoutubeId: published.youtubeId },
        { status: 409 }
      );
    }

    const settings = await getSettings();
    if (!ytConnected(settings)) {
      return NextResponse.json({ error: "ربط قناة يوتوب ماشي واجد — دخل Client ID / Secret / Refresh Token فـ الإعدادات" }, { status: 400 });
    }

    // Boost guard: never publish with missing/weak metadata — fill from the
    // boost packs (hook title, niche hashtags, CTA) before uploading.
    const currentTags: string[] = (() => {
      try { return JSON.parse(clip.hashtags || "[]"); } catch { return []; }
    })();
    const weakMeta = !clip.title?.trim() || currentTags.filter((t) => !t.startsWith("#Shorts")).length < 3;
    let meta = {
      title: clip.title || "",
      description: clip.description || "",
      hashtags: currentTags,
    };
    if (weakMeta) {
      // Audience-aware fill: a clip targeted with a pack keeps its style
      // (English international / Darija arabic) even when metadata went missing.
      const boost = isAudienceKey(clip.audience)
        ? buildAudiencePackage(clip, clip.audience, clip.video.filename)
        : enrichForPublish(clip, clip.video.filename);
      meta = { title: boost.title, description: boost.description, hashtags: boost.hashtags };
      await db.clip.update({
        where: { id: clip.id },
        data: { title: boost.title, description: boost.description, hashtags: JSON.stringify(boost.hashtags) },
      });
    }
    const tags = meta.hashtags;
    if (!tags.includes("#Shorts")) tags.push("#Shorts");
    const { clampTitle } = await import("@/lib/titleLint");
    const lint = (await import("@/lib/titleLint")).lintTitle(meta.title || "");
    if (!lint.ok) {
      console.log("[title-lint]", meta.title, "->", lint.issues.join("; "));
    }

    // 🔒 HARD RULE: GTA VI ONLY (fail-closed) — same gate as WILD publishes
    const clipFilePath = (await ensureClipFileForPublish("main", clip.id)).path;
    const { assertGtaBeforePublish } = await import("@/lib/wild");
    await assertGtaBeforePublish(clipFilePath, settings);

    const { youtubeId } = await publishShort(settings, {
      filePath: clipFilePath,
      title: clampTitle(meta.title || "GTA 6 VIBES Short"),
      description: meta.description || `${meta.title}\n\n${KOFI_LINE}\n\n${tags.join(" ")}`,
      tags: tags.map((t) => t.replace(/^#/, "")),
      privacy: settings.ytPrivacy,
    });

    const updated = await db.clip.update({
      where: { id: clip.id },
      data: { youtubeId, publishedAt: new Date() },
    });
    await afterPublishCleanup("main", clip.id);
    return NextResponse.json({ clip: updated, url: `https://www.youtube.com/shorts/${youtubeId}` });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
