import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import {
  runTipsSearchCycle, tipsBusy, tipsConnected, tipsChannelInfo,
  tipsCreds, tipsTick,
} from "@/lib/tips";
import fs from "fs";
import { KOFI_LINE } from "@/lib/boost";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 🔧 GTA VI TIPS — fully isolated module: YouTube search hunting
 *  (GTA VI vs V differences / glitches / mission walkthroughs) → own pipeline
 *  → own channel. Like Romance, but for tips content.
 *
 *  GET  /api/tips  → settings subset + runs + clips + channel status
 *  POST /api/tips
 *    { action: "hunt-now" }            → search YouTube → import → tips pipeline
 *    { action: "tick" }                → publish due scheduled tips clips
 *    { action: "publish",  clipId }    → publish one tips clip NOW
 *    { action: "schedule", clipId, at} → schedule a tips clip (ISO date)
 *    { action: "cancel",   clipId }    → clear scheduledAt
 *    { action: "approve-all" }         → approve every pending tips clip
 *    { action: "delete",   clipId }    → delete a tips clip row
 *    { action: "set-queries", queries }→ replace the search queries list
 *    { action: "test-channel" }        → verify the tips channel OAuth creds
 */
const TIPS_KEYS = [
  "tipsEnabled", "tipsQueries", "tipsMaxShorts", "tipsMinScore",
  "tipsAutoPublish", "tipsYtPrivacy", "hunterDownloadMinutes", "tipsKickChannels",
] as const;

export async function GET() {
  const settings = await getSettings();
  const runs = await db.tipsRun.findMany({ orderBy: { createdAt: "desc" }, take: 10 });
  const clips = await db.tipsClip.findMany({
    orderBy: [{ scheduledAt: "asc" }, { score: "desc" }],
    take: 60,
  });
  const channel = await tipsChannelInfo(settings);
  const active = runs.find((r) => r.status === "running" || r.status === "processing") ?? null;
  return NextResponse.json({
    settings: Object.fromEntries(TIPS_KEYS.map((k) => [k, settings[k]])),
    connected: tipsConnected(settings),
    channel,
    runs,
    clips,
    active,
    busy: tipsBusy(),
  });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    action?: string; clipId?: string; at?: string; queries?: string[];
  };
  const settings = await getSettings();
  switch (body.action) {
    case "hunt-now": {
      if (tipsBusy()) return NextResponse.json({ error: "Tips pipeline خدام دابا" }, { status: 409 });
      const busyMain = await db.job.findFirst({ where: { status: "running", kind: "pipeline" } });
      if (busyMain) return NextResponse.json({ error: "الـpipeline الرئيسي خدام — تسناه يسالي" }, { status: 409 });
      const r = await runTipsSearchCycle(settings);
      return NextResponse.json({ ok: r.ok, runId: r.runId });
    }
    case "set-queries": {
      if (!Array.isArray(body.queries)) return NextResponse.json({ error: "queries لازم تكون array" }, { status: 400 });
      const clean = body.queries.map((q) => String(q).trim()).filter(Boolean).slice(0, 20);
      await import("@/lib/settings").then((m) => m.saveSettings({ tipsQueries: JSON.stringify(clean) }));
      return NextResponse.json({ ok: true, queries: clean });
    }
    case "tick": {
      const res = await tipsTick();
      return NextResponse.json({ ok: true, ...res });
    }
    case "publish": {
      const clip = body.clipId ? await db.tipsClip.findUnique({ where: { id: body.clipId } }) : null;
      if (!clip) return NextResponse.json({ error: "Tips clip not found" }, { status: 404 });
      if (clip.youtubeId) return NextResponse.json({ error: "راه منشور", youtubeId: clip.youtubeId }, { status: 409 });
      if (!tipsConnected(settings)) {
        return NextResponse.json({ error: "قناة TIPS ماشي مربوطة — حط client id/secret/refresh token فإعدادات TIPS" }, { status: 400 });
      }
      try {
        const { publishShortCreds } = await import("@/lib/youtubePublish");
        const { clampTitle } = await import("@/lib/titleLint");
        let tags: string[] = [];
        try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
        if (!tags.includes("#Shorts")) tags.push("#Shorts");
        const { youtubeId } = await publishShortCreds(tipsCreds(settings), {
          filePath: clip.path,
          title: clampTitle(clip.title || "GTA 6 TIPS 🔧"),
          description: `${clip.description || clip.title}\n\n${KOFI_LINE}\n\n${tags.join(" ")}`,
          tags: tags.map((t) => t.replace(/^#/, "")),
          privacy: settings.tipsYtPrivacy,
        });
        await db.tipsClip.update({
          where: { id: clip.id },
          data: { youtubeId, publishedAt: new Date(), scheduledAt: null, status: "approved" },
        });
        return NextResponse.json({ ok: true, youtubeId, url: `https://youtube.com/shorts/${youtubeId}` });
      } catch (err) {
        return NextResponse.json({ error: (err as Error).message }, { status: 500 });
      }
    }
    case "schedule": {
      const clip = body.clipId ? await db.tipsClip.findUnique({ where: { id: body.clipId } }) : null;
      if (!clip) return NextResponse.json({ error: "Tips clip not found" }, { status: 404 });
      const at = body.at ? new Date(body.at) : null;
      if (!at || isNaN(at.getTime())) return NextResponse.json({ error: "Invalid date" }, { status: 400 });
      await db.tipsClip.update({ where: { id: clip.id }, data: { scheduledAt: at, status: "approved" } });
      return NextResponse.json({ ok: true, scheduledAt: at.toISOString() });
    }
    case "cancel": {
      const clip = body.clipId ? await db.tipsClip.findUnique({ where: { id: body.clipId } }) : null;
      if (!clip) return NextResponse.json({ error: "Tips clip not found" }, { status: 404 });
      await db.tipsClip.update({ where: { id: clip.id }, data: { scheduledAt: null } });
      return NextResponse.json({ ok: true });
    }
    case "approve-all": {
      const res = await db.tipsClip.updateMany({ where: { status: "pending" }, data: { status: "approved" } });
      return NextResponse.json({ ok: true, approved: res.count });
    }
    case "delete": {
      const clip = body.clipId ? await db.tipsClip.findUnique({ where: { id: body.clipId } }) : null;
      if (!clip) return NextResponse.json({ error: "Tips clip not found" }, { status: 404 });
      await db.tipsClip.delete({ where: { id: clip.id } }).catch(() => undefined);
      try { fs.rmSync(clip.path, { force: true }); } catch { /* ignore */ }
      try { fs.rmSync(clip.thumbPath, { force: true }); } catch { /* ignore */ }
      return NextResponse.json({ ok: true });
    }
    case "test-channel": {
      if (!tipsConnected(settings)) return NextResponse.json({ ok: false, error: "ماكاينش creds" }, { status: 400 });
      try {
        const ch = await tipsChannelInfo(settings);
        return NextResponse.json({ ok: true, channel: ch });
      } catch (err) {
        return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 });
      }
    }
    default:
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }
}
