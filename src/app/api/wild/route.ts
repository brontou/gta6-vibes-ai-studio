import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import {
  runWildSearchCycle, wildBusy, wildConnected, wildChannelInfo,
  wildCreds, wildTick,
} from "@/lib/wild";
import fs from "fs";
import { KOFI_LINE } from "@/lib/boost";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 💥 GTA 6 WILD — fully isolated module: crazy/epic/funny moments hunting
 *  (police chases / fails / stunts / WTF moments) → own pipeline → own channel.
 *  Like Romance + TIPS, but for wild moments.
 *
 *  GET  /api/wild  → settings subset + runs + clips + channel status
 *  POST /api/wild
 *    { action: "hunt-now" }            → search → import → wild pipeline
 *    { action: "tick" }                → publish due scheduled wild clips
 *    { action: "publish",  clipId }    → publish one wild clip NOW
 *    { action: "schedule", clipId, at} → schedule a wild clip (ISO date)
 *    { action: "cancel",   clipId }    → clear scheduledAt
 *    { action: "approve-all" }         → approve every pending wild clip
 *    { action: "delete",   clipId }    → delete a wild clip row
 *    { action: "set-queries", queries }→ replace the search queries list
 *    { action: "test-channel" }        → verify the wild channel OAuth creds
 */
const WILD_KEYS = [
  "wildEnabled", "wildQueries", "wildMaxShorts", "wildMinScore",
  "wildAutoPublish", "wildYtPrivacy", "hunterDownloadMinutes", "wildKickChannels",
  "wildTwitchChannels",
] as const;

export async function GET() {
  const settings = await getSettings();
  const runs = await db.wildRun.findMany({ orderBy: { createdAt: "desc" }, take: 10 });
  const clips = await db.wildClip.findMany({
    orderBy: [{ scheduledAt: "asc" }, { score: "desc" }],
    take: 60,
  });
  const channel = await wildChannelInfo(settings);
  const active = runs.find((r) => r.status === "running" || r.status === "processing") ?? null;
  return NextResponse.json({
    settings: Object.fromEntries(WILD_KEYS.map((k) => [k, settings[k]])),
    connected: wildConnected(settings),
    channel,
    runs,
    clips,
    active,
    busy: wildBusy(),
  });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    action?: string; clipId?: string; at?: string; queries?: string[];
  };
  const settings = await getSettings();
  switch (body.action) {
    case "hunt-now": {
      if (wildBusy()) return NextResponse.json({ error: "Wild pipeline خدام دابا" }, { status: 409 });
      const busyMain = await db.job.findFirst({ where: { status: "running", kind: "pipeline" } });
      if (busyMain) return NextResponse.json({ error: "الـpipeline الرئيسي خدام — تسناه يسالي" }, { status: 409 });
      const r = await runWildSearchCycle(settings);
      return NextResponse.json({ ok: r.ok, runId: r.runId });
    }
    case "run-pipeline": {
      // Re-run the WILD pipeline manually on an already-imported video.
      const vid = String(body.videoId || "");
      const video = await db.video.findUnique({ where: { id: vid } });
      if (!video) return NextResponse.json({ error: "Video غير موجود" }, { status: 404 });
      if (wildBusy()) return NextResponse.json({ error: "Wild pipeline خدام دابا" }, { status: 409 });
      const job = await db.job.create({
        data: { videoId: vid, kind: "wild", status: "running", stage: "queued", message: "💥 WILD manual re-run" },
      });
      const { startWild } = await import("@/lib/wild");
      startWild(vid, job.id);
      return NextResponse.json({ ok: true, jobId: job.id, videoId: vid });
    }
    case "set-queries": {
      if (!Array.isArray(body.queries)) return NextResponse.json({ error: "queries لازم تكون array" }, { status: 400 });
      const clean = body.queries.map((q) => String(q).trim()).filter(Boolean).slice(0, 20);
      await import("@/lib/settings").then((m) => m.saveSettings({ wildQueries: JSON.stringify(clean) }));
      return NextResponse.json({ ok: true, queries: clean });
    }
    case "tick": {
      const res = await wildTick();
      return NextResponse.json({ ok: true, ...res });
    }
    case "publish": {
      const clip = body.clipId ? await db.wildClip.findUnique({ where: { id: body.clipId } }) : null;
      if (!clip) return NextResponse.json({ error: "Wild clip not found" }, { status: 404 });
      if (clip.youtubeId) return NextResponse.json({ error: "راه منشور", youtubeId: clip.youtubeId }, { status: 409 });
      if (!wildConnected(settings)) {
        return NextResponse.json({ error: "قناة WILD ماشي مربوطة — حط client id/secret/refresh token فإعدادات WILD" }, { status: 400 });
      }
      try {
        // 🔒 visual gate — GTA VI ONLY
        const { assertGtaBeforePublish } = await import("@/lib/wild");
        await assertGtaBeforePublish(clip.path, settings);
        const { publishShortCreds } = await import("@/lib/youtubePublish");
        const { clampTitle } = await import("@/lib/titleLint");
        let tags: string[] = [];
        try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
        if (!tags.includes("#Shorts")) tags.push("#Shorts");
        const { youtubeId } = await publishShortCreds(wildCreds(settings), {
          filePath: clip.path,
          title: clampTitle(clip.title || "GTA 6 WILD 💥"),
          description: `${clip.description || clip.title}\n\n${KOFI_LINE}\n\n${tags.join(" ")}`,
          tags: tags.map((t) => t.replace(/^#/, "")),
          privacy: settings.wildYtPrivacy,
        });
        await db.wildClip.update({
          where: { id: clip.id },
          data: { youtubeId, publishedAt: new Date(), scheduledAt: null, status: "approved" },
        });
        return NextResponse.json({ ok: true, youtubeId, url: `https://youtube.com/shorts/${youtubeId}` });
      } catch (err) {
        return NextResponse.json({ error: (err as Error).message }, { status: 500 });
      }
    }
    case "schedule": {
      const clip = body.clipId ? await db.wildClip.findUnique({ where: { id: body.clipId } }) : null;
      if (!clip) return NextResponse.json({ error: "Wild clip not found" }, { status: 404 });
      const at = body.at ? new Date(body.at) : null;
      if (!at || isNaN(at.getTime())) return NextResponse.json({ error: "Invalid date" }, { status: 400 });
      await db.wildClip.update({ where: { id: clip.id }, data: { scheduledAt: at, status: "approved" } });
      return NextResponse.json({ ok: true, scheduledAt: at.toISOString() });
    }
    case "cancel": {
      const clip = body.clipId ? await db.wildClip.findUnique({ where: { id: body.clipId } }) : null;
      if (!clip) return NextResponse.json({ error: "Wild clip not found" }, { status: 404 });
      await db.wildClip.update({ where: { id: clip.id }, data: { scheduledAt: null } });
      return NextResponse.json({ ok: true });
    }
    case "approve-all": {
      const res = await db.wildClip.updateMany({ where: { status: "pending" }, data: { status: "approved" } });
      return NextResponse.json({ ok: true, approved: res.count });
    }
    case "delete": {
      const clip = body.clipId ? await db.wildClip.findUnique({ where: { id: body.clipId } }) : null;
      if (!clip) return NextResponse.json({ error: "Wild clip not found" }, { status: 404 });
      await db.wildClip.delete({ where: { id: clip.id } }).catch(() => undefined);
      try { fs.rmSync(clip.path, { force: true }); } catch { /* ignore */ }
      try { fs.rmSync(clip.thumbPath, { force: true }); } catch { /* ignore */ }
      return NextResponse.json({ ok: true });
    }
    case "test-channel": {
      if (!wildConnected(settings)) return NextResponse.json({ ok: false, error: "ماكاينش creds" }, { status: 400 });
      try {
        const ch = await wildChannelInfo(settings);
        return NextResponse.json({ ok: true, channel: ch });
      } catch (err) {
        return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 });
      }
    }
    default:
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }
}
