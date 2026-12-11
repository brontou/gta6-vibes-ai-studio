import { db } from "@/lib/db";
import { getSettings, type StudioSettings } from "@/lib/settings";
import {
  CLIPS_DIR, THUMBS_DIR, FRAMES_DIR, ensureStorageDirs,
  probeVideo, detectScenes, extractFrame, frameStats,
  cutVerticalClip, extractThumbnail,
} from "@/lib/ffmpeg";
import { evaluateRomanceFrames, generateRomanceMetadata, FALLBACK_ROMANCE_METADATA } from "@/lib/glm";
import { publishShortCreds, credsConnected, credsChannel, type YtCreds } from "@/lib/youtubePublish";
import { KOFI_LINE } from "@/lib/boost";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

const execAsync = promisify(exec);
const BASE = process.env.APP_BASE_URL || "http://localhost:3000";

/* ── busy lock (independent from the main pipeline, but they never run in
      parallel because ffmpeg is the bottleneck — check both) ───────────── */

const globalForRomance = globalThis as unknown as { __gtaRomance?: string | null };

export function romanceBusy(): boolean {
  return !!globalForRomance.__gtaRomance;
}

async function updateJob(jobId: string, patch: Partial<{ stage: string; progress: number; message: string; status: string; error: string | null }>) {
  await db.job.update({ where: { id: jobId }, data: { ...patch } }).catch(() => undefined);
}

/* ── romance channel creds ────────────────────────────────────────────── */

export function romanceCreds(s: StudioSettings): YtCreds {
  return {
    clientId: s.romanceYtClientId,
    clientSecret: s.romanceYtClientSecret,
    refreshToken: s.romanceYtRefreshToken,
  };
}

export function romanceConnected(s: StudioSettings): boolean {
  return credsConnected(romanceCreds(s));
}

export async function romanceChannelInfo(s: StudioSettings): Promise<{ id: string; title: string; thumb: string; connected: boolean }> {
  if (!romanceConnected(s)) return { id: "", title: "", thumb: "", connected: false };
  try {
    const ch = await credsChannel(romanceCreds(s));
    return { ...ch, connected: true };
  } catch {
    return { id: "", title: "", thumb: "", connected: true }; // creds set but endpoint failed
  }
}

/* ── Kick VOD discovery for romance channels ──────────────────────────── */

export async function ensureYtDlpRomance(): Promise<string | null> {
  try {
    const { stdout } = await execAsync("python3 -m yt_dlp --version", { timeout: 30_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function kickChannelVods(channel: string): Promise<{ id: string; url: string; title: string; durationSec: number }[]> {
  const { stdout } = await execAsync(
    `python3 -m yt_dlp --impersonate chrome --flat-playlist --no-warnings --print "%(id)s\\t%(duration)s\\t%(title)s" "https://kick.com/${channel}/videos"`,
    { timeout: 120_000 }
  );
  return stdout
    .split(/\n|\\n/) // yt-dlp may print real or literal newlines
    .filter(Boolean)
    .map((line) => {
      const [id, dur, ...t] = line.split(/\t|\\t/); // yt-dlp may print real or literal tabs
      return { id: id.trim(), url: `https://kick.com/${channel}/videos/${id.trim()}`, title: (t.join(" ") || "").slice(0, 180), durationSec: Number(dur) || 0 };
    })
    .filter((v) => /^[0-9a-f-]{36}$/.test(v.id) && v.durationSec > 60); // skip live/junk entries
}

/* ── one romance hunt cycle: newest VOD → import with romance flag ────── */

export async function runRomanceCycle(settings: StudioSettings): Promise<{ runId: string; ok: boolean }> {
  const run = await db.romanceRun.create({
    data: { status: "running", stage: "search", message: "كنقلب على أحسن لقطة رومانسية…" },
  });
  const log = async (msg: string) => {
    const r = await db.romanceRun.findUnique({ where: { id: run.id } });
    const arr: { ts: string; msg: string }[] = JSON.parse(r?.log || "[]");
    arr.push({ ts: new Date().toISOString(), msg });
    await db.romanceRun.update({
      where: { id: run.id },
      data: { log: JSON.stringify(arr.slice(-60)) },
    }).catch(() => undefined);
  };
  try {
    const ytdlp = await ensureYtDlpRomance();
    if (!ytdlp) {
      await db.romanceRun.update({ where: { id: run.id }, data: { status: "failed", message: "yt-dlp ماشي موجود" } });
      return { runId: run.id, ok: false };
    }
    const channels = settings.romanceKickChannels.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12); // support 10+ channels per hunt cycle
    const twitchChannels = (settings.romanceTwitchChannels || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12);
    const imported = new Set(
      (await db.video.findMany({ select: { sourceUrl: true } })).map((v) => v.sourceUrl).filter(Boolean)
    );
    const all: { url: string; title: string; channel: string; durationSec: number }[] = [];
    for (const ch of channels) {
      try {
        const vods = await kickChannelVods(ch);
        for (const v of vods.slice(0, 5)) {
          if (!imported.has(v.url)) all.push({ ...v, channel: `kick/${ch}` });
        }
      } catch (e) {
        await log(`فشل البحث فـ Kick/${ch}: ${(e as Error).message.slice(0, 120)}`);
      }
    }
    // Twitch works from this server IP (YouTube bot-checks it) — always scan
    const { twitchChannelVods } = await import("@/lib/twitch");
    for (const ch of twitchChannels) {
      try {
        const vods = await twitchChannelVods(ch);
        for (const v of vods.slice(0, 5)) {
          if (!imported.has(v.url)) all.push({ ...v, channel: `twitch/${ch}` });
        }
      } catch (e) {
        await log(`فشل البحث فـ Twitch/${ch}: ${(e as Error).message.slice(0, 120)}`);
      }
    }
    // prefer on-topic GTA RP VODs by title, then longest = most material.
    // avoids burning a cycle on a WoW stream or a charity event.
    const RP_RE = /gta|nopixel|rp\b|roleplay|grand theft auto/i;
    const onTopic = all.filter((v) => RP_RE.test(v.title));
    const pool = onTopic.length > 0 ? onTopic : all;
    pool.sort((a, b) => b.durationSec - a.durationSec);
    await log(`لقيت ${all.length} VOD جديد (${channels.length} Kick + ${twitchChannels.length} Twitch) — ${onTopic.length} على موضوع GTA RP`);
    if (all.length === 0) {
      await db.romanceRun.update({ where: { id: run.id }, data: { status: "completed", stage: "done", message: "ماكاينش VOD جديد — كولشي متحلل" } });
      return { runId: run.id, ok: false };
    }

    const cand = pool[0];
    await db.romanceRun.update({
      where: { id: run.id },
      data: {
        stage: "download", sourceUrl: cand.url, title: cand.title, channel: cand.channel,
        message: `كنحمل وأحلل: ${cand.title.slice(0, 60)}`,
      },
    });
    await log(`تحميل (${cand.channel}): ${cand.title.slice(0, 80)}`);

    // skip intros: sample the MIDDLE of long VODs where actual RP romance happens
    const startMin = cand.durationSec > 1800
      ? Math.floor(cand.durationSec * (0.25 + Math.random() * 0.35) / 60)
      : 0;
    const r = await fetch(`${BASE}/api/youtube/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: cand.url, maxMinutes: settings.hunterDownloadMinutes, startMinutes: startMin, romance: true }),
    }).catch(() => null);
    if (r && r.ok) {
      const d = (await r.json().catch(() => ({}))) as { videoId?: string };
      await db.romanceRun.update({
        where: { id: run.id },
        data: { status: "processing", stage: "pipeline", videoId: d.videoId ?? null, message: "كنتسناو التحليل الرومانسي…" },
      });
      await log("الاستيراد بدى ✅ — pipeline الرومانسية أوتوماتيك");
      return { runId: run.id, ok: true };
    }
    const err = r ? await r.json().catch(() => ({})) : {};
    await db.romanceRun.update({ where: { id: run.id }, data: { status: "failed", message: String(err.error ?? "فشل الاستيراد") } });
    return { runId: run.id, ok: false };
  } catch (e) {
    await db.romanceRun.update({ where: { id: run.id }, data: { status: "failed", message: (e as Error).message } });
    return { runId: run.id, ok: false };
  }
}


/* ── YouTube love-keyword search cycle (phase 1 of the romance plan) ───── */

export async function runRomanceSearchCycle(settings: StudioSettings): Promise<{ runId: string; ok: boolean }> {
  const { searchYouTube } = await import("@/lib/tips"); // yt-dlp search helper (no circular deps)
  const run = await db.romanceRun.create({
    data: { status: "running", stage: "search", message: "كنقلب على فيديوهات love فـ YouTube…" },
  });
  const log = async (msg: string) => {
    const r = await db.romanceRun.findUnique({ where: { id: run.id } });
    const arr: { ts: string; msg: string }[] = JSON.parse(r?.log || "[]");
    arr.push({ ts: new Date().toISOString(), msg });
    await db.romanceRun.update({ where: { id: run.id }, data: { log: JSON.stringify(arr.slice(-60)) } }).catch(() => undefined);
  };
  try {
    const queries: string[] = (() => {
      try { return JSON.parse(settings.romanceQueries || "[]"); } catch { return []; }
    })().filter((q) => typeof q === "string" && q.trim());
    if (queries.length === 0) {
      await db.romanceRun.update({ where: { id: run.id }, data: { status: "failed", message: "ماكاينش كلمات مفتاحية love فالإعدادات" } });
      return { runId: run.id, ok: false };
    }
    const imported = new Set(
      (await db.video.findMany({ select: { sourceUrl: true } })).map((v) => v.sourceUrl).filter(Boolean)
    );
    const start = Math.floor(Math.random() * queries.length);
    for (let i = 0; i < queries.length; i++) {
      const q = queries[(start + i) % queries.length];
      try {
        const results = await searchYouTube(q, 8);
        await log(`البحث: "${q}" — ${results.length} نتائج`);
        const cand = results.find((v) => !imported.has(v.url) && v.durationSec >= 180 && v.durationSec <= 7200);
        if (!cand) continue;
        await db.romanceRun.update({
          where: { id: run.id },
          data: { stage: "download", sourceUrl: cand.url, title: cand.title, message: `كنحمل: ${cand.title.slice(0, 60)}` },
        });
        await log(`تحميل (⚡ YouTube): ${cand.title.slice(0, 80)}`);
        const r = await fetch(`${BASE}/api/youtube/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: cand.url, maxMinutes: Math.min(settings.hunterDownloadMinutes, 12), romance: true }),
        }).catch(() => null);
        if (r && r.ok) {
          const d = (await r.json().catch(() => ({}))) as { videoId?: string };
          if (d.videoId && (await waitForHandoff(d.videoId)) === "failed") {
            await log("فشل التحميل — كنجرب التالي");
            continue;
          }
          await db.romanceRun.update({
            where: { id: run.id },
            data: { status: "processing", stage: "pipeline", videoId: d.videoId ?? null, message: "كنتسناو التحليل الرومانسي…" },
          });
          await log("الاستيراد بدى ✅ — pipeline الرومانسية أوتوماتيك");
          return { runId: run.id, ok: true };
        }
        const err = r ? await r.json().catch(() => ({})) : {};
        await log(`فشل الاستيراد: ${String(err.error ?? "").slice(0, 120)}`);
      } catch (e) {
        await log(`فشل البحث "${q}": ${(e as Error).message.slice(0, 120)}`);
      }
    }
    // All queries exhausted (or downloads blocked). Two known outcomes:
    //  1. YouTube bot-check on this server IP → need YOUTUBE_COOKIES_FILE
    //  2. genuinely no fresh results → fall back to Kick RP VODs (plan B)
    const cookiesSet = !!process.env.YOUTUBE_COOKIES_FILE && fs.existsSync(process.env.YOUTUBE_COOKIES_FILE);
    const blocked = !cookiesSet; // bot-check without cookies is the default state on cloud IPs
    await db.romanceRun.update({
      where: { id: run.id },
      data: {
        status: "completed", stage: "done",
        message: blocked
          ? "YouTube كيبلوكي التحميل من IP السيرفر (bot-check) — خاص cookies. كنجربو Kick VODs دابا (plan B)"
          : "ماكاينش نتيجة مناسبة بكلمات love — كنجربو Kick VODs دابا (plan B)",
      },
    });
    // plan B: fall back to the working Kick VOD hunter so a cycle never comes back empty
    const fallback = await runRomanceCycle(settings);
    return { runId: fallback.ok ? fallback.runId : run.id, ok: fallback.ok };
  } catch (e) {
    await db.romanceRun.update({ where: { id: run.id }, data: { status: "failed", message: (e as Error).message } });
    return { runId: run.id, ok: false };
  }
}


/* ── wait until import hands off to a pipeline (or fails) ─────────────── */
async function waitForHandoff(videoId: string, timeoutMs = 240_000): Promise<"ok" | "failed"> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const jobs = await db.job.findMany({ where: { videoId }, orderBy: { createdAt: "desc" }, take: 3 });
    if (jobs.some((j) => j.status === "failed")) return "failed";
    const pipe = jobs.find((j) => ["romance", "tips", "pipeline"].includes(j.kind));
    if (pipe && (pipe.status === "running" || pipe.status === "queued")) return "ok";
    await new Promise((r) => setTimeout(r, 5000));
  }
  return "failed";
}

/* ── ROMANCE PIPELINE: probe → frames → GLM romance → cut → publish ───── */

export async function runRomancePipeline(videoId: string, jobId: string): Promise<void> {
  globalForRomance.__gtaRomance = jobId;
  const settings = await getSettings();
  try {
    ensureStorageDirs();
    await db.video.update({ where: { id: videoId }, data: { status: "processing" } });
    await updateJob(jobId, { status: "running", stage: "romance-probe", progress: 2, message: "💗 Romance: فحص الفيديو…", error: null });

    const video = await db.video.findUnique({ where: { id: videoId } });
    if (!video) throw new Error("Video not found");
    if (!fs.existsSync(video.path)) throw new Error(`الملف المصدر مفقود: ${video.path} — الساندبوكس ممكن محاه (عاود الاستيراد)`);
    const probe = await probeVideo(video.path);
    await updateJob(jobId, { stage: "romance-scenes", progress: 12, message: `💗 Romance: ${probe.durationSec.toFixed(0)}s — كنقلب على تغيرات المشاهد…` });
    const sceneTimes = await detectScenes(video.path, settings.sceneThreshold, probe.durationSec);

    const SHORTS_MAX_SEC = 60;
    const clipLen = Math.min(
      SHORTS_MAX_SEC,
      Math.min(settings.clipMaxDuration, Math.max(settings.clipMinDuration, (settings.clipMinDuration + settings.clipMaxDuration) / 2))
    );
    const candidates: { start: number; end: number }[] = [];
    const step = Math.max(clipLen * 0.6, 8);
    for (let t = 0; t + clipLen <= probe.durationSec + 0.5; t += step) {
      const end = Math.min(t + clipLen, probe.durationSec);
      if (end - t < settings.clipMinDuration) break;
      candidates.push({ start: Math.round(t * 10) / 10, end: Math.round(end * 10) / 10 });
    }
    if (candidates.length === 0) candidates.push({ start: 0, end: Math.min(clipLen, probe.durationSec) });
    await updateJob(jobId, { stage: "romance-frames", progress: 25, message: `💗 ${candidates.length} لحظة مرشحة — كنستخرج الإطارات…` });

    const scored: { start: number; end: number; framePath: string; heuristic: number; glmScore: number | null; glmReason: string | null; final: number }[] = [];
    const batches: { index: number; framePath: string }[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const framePath = path.join(FRAMES_DIR, `${videoId}_r${i}.jpg`);
      await extractFrame(video.path, (c.start + c.end) / 2, framePath);
      const stats = await frameStats(framePath);
      const sceneDensity = sceneTimes.filter((s) => s >= c.start && s <= c.end).length / Math.max(1, c.end - c.start);
      // romantic scenes are calm: softer light, moderate contrast
      const heuristic = Math.round((1 - Math.abs(stats.brightness - 0.45) * 2) * 40 + Math.min(30, sceneDensity * 20) + (stats.contrast > 0.2 && stats.contrast < 0.7 ? 30 : 10));
      scored.push({ ...c, framePath, heuristic, glmScore: null, glmReason: null, final: heuristic });
      batches.push({ index: i, framePath });
      await updateJob(jobId, { stage: "romance-frames", progress: 25 + Math.round((i / candidates.length) * 25), message: `💗 إطار ${i + 1}/${candidates.length}` });
    }

    // GLM romance evaluation (sampled frames only)
    if (settings.aiEnabled) {
      await updateJob(jobId, { stage: "romance-ai", progress: 55, message: `💗 كنعيط لـ GLM (${settings.glmVisionModel}) باش يقلب على الرومانسية…` });
      const sample = batches
        .slice()
        .sort((a, b) => scored[b.index].heuristic - scored[a.index].heuristic)
        .slice(0, 6);
      const evals = await evaluateRomanceFrames(sample, settings);
      if (evals) {
        for (const ev of evals) {
          const s = scored[ev.index];
          if (!s) continue;
          s.glmScore = ev.score;
          s.glmReason = ev.reason;
          s.final = Math.round(s.heuristic * 0.35 + ev.score * 0.65);
        }
        await updateJob(jobId, { stage: "romance-ai", progress: 66, message: `💗 GLM قيّم ${evals.length} لحظة رومانسية` });
      } else {
        await updateJob(jobId, { stage: "romance-ai", progress: 66, message: "💗 GLM unavailable — heuristic only" });
      }
    }

    // pick top N above romanceMinScore
    const topN = Math.max(1, Math.min(scored.length, settings.romanceMaxShorts || 4));
    const chosen = scored
      .slice()
      .filter((s) => s.final >= Math.min(settings.romanceMinScore, 90))
      .sort((a, b) => b.final - a.final)
      .slice(0, topN)
      .sort((a, b) => a.start - b.start);
    if (chosen.length === 0) {
      await db.video.update({ where: { id: videoId }, data: { status: "analyzed" } });
      await updateJob(jobId, { status: "completed", stage: "done", progress: 100, message: "💗 ماكاينش لحظات رومانسية كافية فهاد الفيديو (score واطي)" });
      return;
    }
    await updateJob(jobId, { stage: "romance-cut", progress: 72, message: `💗 كنقص أفضل ${chosen.length} لحظة رومانسية…` });

    await db.romanceClip.deleteMany({ where: { videoId } });
    let done = 0;
    for (const c of chosen) {
      const clipId = `${videoId}_r${c.start.toFixed(0)}s`;
      const clipPath = path.join(CLIPS_DIR, clipId + ".mp4");
      const thumbPath = path.join(THUMBS_DIR, clipId + ".jpg");
      try {
        await cutVerticalClip({
          srcPath: video.path,
          startSec: c.start,
          endSec: c.end,
          outPath: clipPath,
          watermarkText: "GTA VI ROMANCE",
          outputWidth: Math.min(settings.outputWidth, settings.outputHeight),
          outputHeight: Math.max(settings.outputWidth, settings.outputHeight),
          quality: settings.quality,
          subtitlesPath: null,
        });
        await extractThumbnail(clipPath, thumbPath);
        await db.romanceClip.create({
          data: {
            videoId, startSec: c.start, endSec: c.end, path: clipPath, thumbPath,
            score: c.final, glmReason: c.glmReason, status: "pending",
          },
        });
      } catch (err) {
        await updateJob(jobId, { stage: "romance-cut", message: `Clip ${c.start}s failed: ${(err as Error).message}` });
      }
      done++;
      await updateJob(jobId, { stage: "romance-cut", progress: 72 + Math.round((done / chosen.length) * 15), message: `💗 كليب رومانسي ${done}/${chosen.length}` });
    }

    // metadata (romance tone, Arabic)
    const clips = await db.romanceClip.findMany({ where: { videoId } });
    for (const clip of clips) {
      const context =
        `Clip رومانسي من GTA 6 ("${video.filename}")، ${Math.round(clip.endSec - clip.startSec)}s، يبدا فـ ${Math.round(clip.startSec)}s. ` +
        `نقطة الرومانسية ${Math.round(clip.score)}/100. ` +
        (clip.glmReason ? `النموذج لاحظ: ${clip.glmReason}.` : "");
      const meta = await generateRomanceMetadata(context, settings);
      const final = meta ?? FALLBACK_ROMANCE_METADATA;
      await db.romanceClip.update({
        where: { id: clip.id },
        data: { title: final.title, description: final.description, hashtags: JSON.stringify(final.hashtags) },
      });
    }

    // auto-publish to the ISOLATED romance channel
    if (settings.romanceAutoPublish && romanceConnected(settings) && clips.length > 0) {
      await updateJob(jobId, { stage: "romance-publish", progress: 95, message: "💗 كننشر على قناة GTA VI Romance…" });
      for (const clip of clips) {
        if (clip.score < settings.romanceMinScore) continue;
        try {
          let tags: string[] = [];
          try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
          if (!tags.includes("#Shorts")) tags.push("#Shorts");
          const { lintTitle: _lt, clampTitle: _ct } = await import("@/lib/titleLint");
          const _lint = _lt(clip.title || "");
          const { youtubeId } = await publishShortCreds(romanceCreds(settings), {
            filePath: clip.path,
            title: _lint.ok ? (clip.title || "لحظة رومانسية من GTA 6 💗") : _ct(clip.title || "لحظة رومانسية من GTA 6 💗"),
            description: `${clip.description || clip.title}\n\n${KOFI_LINE}\n\n${tags.join(" ")}`,
            tags: tags.map((t) => t.replace(/^#/, "")),
            privacy: settings.romanceYtPrivacy,
          });
          await db.romanceClip.update({ where: { id: clip.id }, data: { youtubeId, publishedAt: new Date(), status: "approved" } });
          await db.romanceRun.updateMany({
            where: { status: { in: ["running", "processing"] } },
            data: { published: { increment: 1 } },
          }).catch(() => undefined);
        } catch (pubErr) {
          await updateJob(jobId, { stage: "romance-publish", message: `فشل نشر ${clip.id}: ${(pubErr as Error).message.slice(0, 200)}` });
        }
      }
    } else {
      await db.romanceClip.updateMany({ where: { videoId, status: "pending" }, data: { status: "approved" } });
    }

    await db.video.update({ where: { id: videoId }, data: { status: "analyzed" } });
    await updateJob(jobId, {
      status: "completed", stage: "done", progress: 100,
      message: `💗 Romance كمل: ${clips.length} لحظة رومانسية على قناة GTA VI Romance`,
    });
  } catch (err) {
    const message = (err as Error).message ?? "Unknown romance pipeline error";
    await db.video.update({ where: { id: videoId }, data: { status: "failed" } }).catch(() => undefined);
    await updateJob(jobId, { status: "failed", stage: "error", error: message, message: `Romance pipeline failed: ${message}` }).catch(() => undefined);
  } finally {
    globalForRomance.__gtaRomance = null;
  }
}

export function startRomance(videoId: string, jobId: string): void {
  void runRomancePipeline(videoId, jobId).catch((err) => {
    console.error("[romance] unhandled:", err);
    globalForRomance.__gtaRomance = null;
  });
}

/** Publishes due scheduled romance clips (called by /api/romance tick). */
export async function romanceTick(): Promise<{ processed: number; results: { id: string; title: string; ok: boolean; url?: string; error?: string }[] }> {
  const now = new Date();
  const due = await db.romanceClip.findMany({
    where: { scheduledAt: { not: null, lte: now }, youtubeId: null },
    orderBy: { scheduledAt: "asc" },
  });
  const results: { id: string; title: string; ok: boolean; url?: string; error?: string }[] = [];
  if (due.length === 0) return { processed: 0, results };
  const settings = await getSettings();
  for (const clip of due) {
    try {
      if (!romanceConnected(settings)) throw new Error("قناة Romance ماشي مربوطة");
      let tags: string[] = [];
      try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
      if (!tags.includes("#Shorts")) tags.push("#Shorts");
      const { youtubeId } = await publishShortCreds(romanceCreds(settings), {
        filePath: clip.path,
        title: clip.title || "لحظة رومانسية من GTA 6 💗",
        description: `${clip.description || clip.title}\n\n${KOFI_LINE}\n\n${tags.join(" ")}`,
        tags: tags.map((t) => t.replace(/^#/, "")),
        privacy: settings.romanceYtPrivacy,
      });
      await db.romanceClip.update({ where: { id: clip.id }, data: { youtubeId, publishedAt: new Date(), scheduledAt: null, status: "approved" } });
      results.push({ id: clip.id, title: clip.title, ok: true, url: `https://youtube.com/shorts/${youtubeId}` });
    } catch (err) {
      const msg = (err as Error).message;
      if (msg.includes("exceeded the number of videos")) {
        const next = new Date();
        next.setDate(next.getDate() + 1);
        next.setHours(9, 15, 0, 0);
        await db.romanceClip.update({ where: { id: clip.id }, data: { scheduledAt: next } }).catch(() => undefined);
        results.push({ id: clip.id, title: clip.title, ok: false, error: `quota وصل — تلغى لـ ${next.toISOString()}` });
      } else {
        results.push({ id: clip.id, title: clip.title, ok: false, error: msg });
      }
    }
  }
  return { processed: due.length, results };
}
