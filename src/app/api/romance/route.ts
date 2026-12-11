import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import {
  runRomanceCycle, runRomanceSearchCycle, romanceBusy, romanceConnected, romanceChannelInfo,
  romanceCreds, romanceTick, ensureYtDlpRomance,
} from "@/lib/romance";
import { KOFI_LINE } from "@/lib/boost";
import type { StudioSettings } from "@/lib/settings";
import fs from "fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 💗 GTA VI ROMANCE — fully isolated module, own channel, own system.
 *
 *  GET  /api/romance  → settings subset + runs + clips + channel status
 *  POST /api/romance
 *    { action: "hunt-now" }            → grab newest VOD from romance channels → romance pipeline
 *    { action: "tick" }                → publish due scheduled romance clips
 *    { action: "publish",  clipId }    → publish one romance clip NOW
 *    { action: "schedule", clipId, at} → schedule a romance clip (ISO date)
 *    { action: "cancel",   clipId }    → clear scheduledAt
 *    { action: "approve-all" }         → approve every pending romance clip
 *    { action: "delete",   clipId }    → delete a romance clip row
 *    { action: "test-channel" }        → verify the romance channel OAuth creds
 */
const ROMANCE_KEYS: (keyof StudioSettings)[] = [
  "romanceEnabled", "romanceKickChannels", "romanceMaxShorts",
  "romanceMinScore", "romanceAutoPublish", "romanceYtPrivacy", "hunterDownloadMinutes",
  "romanceQueries", "romanceTwitchChannels",
] as const;

export async function GET() {
  const settings = await getSettings();
  const runs = await db.romanceRun.findMany({ orderBy: { createdAt: "desc" }, take: 10 });
  const clips = await db.romanceClip.findMany({
    orderBy: [{ scheduledAt: "asc" }, { score: "desc" }],
    take: 60,
  });
  const channel = await romanceChannelInfo(settings);
  const active = runs.find((r) => r.status === "running" || r.status === "processing") ?? null;
  return NextResponse.json({
    settings: Object.fromEntries(ROMANCE_KEYS.map((k) => [k, settings[k]])),
    connected: romanceConnected(settings),
    channel,
    runs,
    clips,
    active,
    busy: romanceBusy(),
    ytDlp: await ensureYtDlpRomance(),
  });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    action?: string; clipId?: string; at?: string; videoId?: string;
  };
  const settings = await getSettings();
  switch (body.action) {
    case "search-hunt": {
      // phase 1: YouTube search with love keywords → romance pipeline
      if (romanceBusy()) return NextResponse.json({ error: "Romance pipeline خدام دابا" }, { status: 409 });
      const busyMain = await db.job.findFirst({ where: { status: "running", kind: { in: ["pipeline", "romance", "tips"] } } });
      if (busyMain) return NextResponse.json({ error: "شي pipeline آخر خدام — تسناه يسالي" }, { status: 409 });
      const r = await runRomanceSearchCycle(settings);
      return NextResponse.json({ ok: r.ok, runId: r.runId });
    }
    case "hunt-now": {
      if (romanceBusy()) return NextResponse.json({ error: "Romance pipeline خدام دابا" }, { status: 409 });
      const busyMain = await db.job.findFirst({ where: { status: "running", kind: "pipeline" } });
      if (busyMain) return NextResponse.json({ error: "الـpipeline الرئيسي خدام — تسناه يسالي" }, { status: 409 });
      const r = await runRomanceCycle(settings);
      return NextResponse.json({ ok: r.ok, runId: r.runId });
    }
    case "tick": {
      const res = await romanceTick();
      return NextResponse.json({ ok: true, ...res });
    }
    case "publish": {
      const clip = body.clipId ? await db.romanceClip.findUnique({ where: { id: body.clipId } }) : null;
      if (!clip) return NextResponse.json({ error: "Romance clip not found" }, { status: 404 });
      if (clip.youtubeId) return NextResponse.json({ error: "راه منشور", youtubeId: clip.youtubeId }, { status: 409 });
      if (!romanceConnected(settings)) {
        return NextResponse.json({ error: "قناة Romance ماشي مربوطة — حط client id/secret/refresh token فإعدادات Romance" }, { status: 400 });
      }
      try {
        const { publishShortCreds } = await import("@/lib/youtubePublish");
        const { lintTitle, clampTitle } = await import("@/lib/titleLint");
        let tags: string[] = [];
        try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
        if (!tags.includes("#Shorts")) tags.push("#Shorts");
        const lint = lintTitle(clip.title || "");
        const safeTitle = lint.ok ? (clip.title || "لحظة رومانسية من GTA 6 💗") : clampTitle(clip.title || "لحظة رومانسية من GTA 6 💗");
        const { youtubeId } = await publishShortCreds(romanceCreds(settings), {
          filePath: clip.path,
          title: safeTitle,
          description: `${clip.description || clip.title}\n\n${KOFI_LINE}\n\n${tags.join(" ")}`,
          tags: tags.map((t) => t.replace(/^#/, "")),
          privacy: settings.romanceYtPrivacy,
        });
        await db.romanceClip.update({
          where: { id: clip.id },
          data: { youtubeId, publishedAt: new Date(), scheduledAt: null, status: "approved" },
        });
        return NextResponse.json({ ok: true, youtubeId, url: `https://youtube.com/shorts/${youtubeId}` });
      } catch (err) {
        return NextResponse.json({ error: (err as Error).message }, { status: 500 });
      }
    }
    case "schedule": {
      if (!body.clipId || !body.at) return NextResponse.json({ error: "clipId + at مطلوبين" }, { status: 400 });
      const c = await db.romanceClip.update({
        where: { id: body.clipId },
        data: { scheduledAt: new Date(body.at) },
      }).catch(() => null);
      if (!c) return NextResponse.json({ error: "clip not found" }, { status: 404 });
      return NextResponse.json({ ok: true, scheduledAt: c.scheduledAt });
    }
    case "cancel": {
      if (!body.clipId) return NextResponse.json({ error: "clipId مطلوب" }, { status: 400 });
      await db.romanceClip.update({ where: { id: body.clipId }, data: { scheduledAt: null } });
      return NextResponse.json({ ok: true });
    }
    case "approve-all": {
      const n = await db.romanceClip.updateMany({ where: { status: "pending" }, data: { status: "approved" } });
      return NextResponse.json({ ok: true, updated: n.count });
    }
    case "delete": {
      if (!body.clipId) return NextResponse.json({ error: "clipId مطلوب" }, { status: 400 });
      const clip = await db.romanceClip.findUnique({ where: { id: body.clipId } });
      if (clip) {
        for (const p of [clip.path, clip.thumbPath]) {
          try { fs.existsSync(p) && fs.unlinkSync(p); } catch { /* already gone */ }
        }
        await db.romanceClip.delete({ where: { id: body.clipId } });
      }
      return NextResponse.json({ ok: true });
    }
    case "test-channel": {
      try {
        const ch = await romanceChannelInfo(settings);
        return NextResponse.json({ ok: true, channel: ch });
      } catch (err) {
        return NextResponse.json({ ok: false, error: (err as Error).message });
      }
    }
    default:
      return NextResponse.json({ error: "action غير معروف (hunt-now | tick | publish | schedule | cancel | approve-all | delete | test-channel)" }, { status: 400 });
  }
}
