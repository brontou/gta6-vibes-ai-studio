import { db } from "@/lib/db";
import { getSettings, type StudioSettings } from "@/lib/settings";
import {
  CLIPS_DIR, THUMBS_DIR, FRAMES_DIR, ensureStorageDirs,
  probeVideo, detectScenes, extractFrame, frameStats,
  cutVerticalClip, extractThumbnail,
} from "@/lib/ffmpeg";
import { evaluateTipsFrames, generateTipsMetadata, FALLBACK_TIPS_METADATA } from "@/lib/glm";
import { publishShortCreds, credsConnected, credsChannel, type YtCreds } from "@/lib/youtubePublish";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

const execAsync = promisify(exec);
const BASE = process.env.APP_BASE_URL || "http://localhost:3000";

/* ── busy lock (independent from main + romance pipelines) ─────────────── */

const globalForTips = globalThis as unknown as { __gtaTips?: string | null };

export function tipsBusy(): boolean {
  return !!globalForTips.__gtaTips;
}

async function updateJob(jobId: string, patch: Partial<{ stage: string; progress: number; message: string; status: string; error: string | null }>) {
  await db.job.update({ where: { id: jobId }, data: { ...patch } }).catch(() => undefined);
}

/* ── tips channel creds (channel #3) ──────────────────────────────────── */

export function tipsCreds(s: StudioSettings): YtCreds {
  return {
    clientId: s.tipsYtClientId,
    clientSecret: s.tipsYtClientSecret,
    refreshToken: s.tipsYtRefreshToken,
  };
}

export function tipsConnected(s: StudioSettings): boolean {
  return credsConnected(tipsCreds(s));
}

export async function tipsChannelInfo(s: StudioSettings): Promise<{ id: string; title: string; thumb: string; connected: boolean }> {
  if (!tipsConnected(s)) return { id: "", title: "", thumb: "", connected: false };
  try {
    const ch = await credsChannel(tipsCreds(s));
    return { ...ch, connected: true };
  } catch {
    return { id: "", title: "", thumb: "", connected: true };
  }
}

/* ── YouTube search via yt-dlp (no API key needed) ────────────────────── */

export async function searchYouTube(query: string, limit = 8): Promise<{ id: string; url: string; title: string; durationSec: number }[]> {
  const { stdout } = await execAsync(
    `python3 -m yt_dlp --impersonate chrome --flat-playlist --no-warnings --print "%(id)s|%(duration)s|%(title)s" "ytsearch${limit}:${query}"`,
    { timeout: 120_000 }
  );
  return stdout
    .split(/\n|\\n/)
    .filter(Boolean)
    .map((line) => {
      const [id, dur, ...t] = line.split(/\t|\|/);
      return {
        id: (id ?? "").trim(),
        url: `https://www.youtube.com/watch?v=${(id ?? "").trim()}`,
        title: (t.join(" ") || "").slice(0, 180),
        durationSec: Number(dur) || 0,
      };
    })
    .filter((v) => /^[A-Za-z0-9_-]{11}$/.test(v.id) && v.durationSec > 120); // skip shorts + junk
}


/* ── Kick VOD discovery for tips channels (works on this IP, unlike YouTube) ── */

async function kickChannelVods(channel: string): Promise<{ id: string; url: string; title: string; durationSec: number }[]> {
  const { stdout } = await execAsync(
    `python3 -m yt_dlp --impersonate chrome --flat-playlist --no-warnings --print "%(id)s\t%(duration)s\t%(title)s" "https://kick.com/${channel}/videos"`,
    { timeout: 120_000 }
  );
  return stdout
    .split(/\n|\\n/)
    .filter(Boolean)
    .map((line) => {
      const [id, dur, ...t] = line.split(/\t|\\t/);
      return { id: (id ?? "").trim(), url: `https://kick.com/${channel}/videos/${(id ?? "").trim()}`, title: (t.join(" ") || "").slice(0, 180), durationSec: Number(dur) || 0 };
    })
    .filter((v) => /^[0-9a-f-]{36}$/.test(v.id) && v.durationSec > 60);
}

/* ── one tips hunt cycle: search queries → import with tips flag ──────── */

export async function runTipsSearchCycle(settings: StudioSettings): Promise<{ runId: string; ok: boolean }> {
  const run = await db.tipsRun.create({
    data: { status: "running", stage: "search", message: "كنقلب على فيديوهات الفروقات والكليتشات والمهام…" },
  });
  const log = async (msg: string) => {
    const r = await db.tipsRun.findUnique({ where: { id: run.id } });
    const arr: { ts: string; msg: string }[] = JSON.parse(r?.log || "[]");
    arr.push({ ts: new Date().toISOString(), msg });
    await db.tipsRun.update({ where: { id: run.id }, data: { log: JSON.stringify(arr.slice(-60)) } }).catch(() => undefined);
  };
  try {
    const queries: string[] = (() => {
      try { return JSON.parse(settings.tipsQueries || "[]"); } catch { return []; }
    })().filter((q) => typeof q === "string" && q.trim());
    if (queries.length === 0) {
      await db.tipsRun.update({ where: { id: run.id }, data: { status: "failed", message: "ماكاينش كلمات مفتاحية فالإعدادات" } });
      return { runId: run.id, ok: false };
    }

    const imported = new Set(
      (await db.video.findMany({ select: { sourceUrl: true } })).map((v) => v.sourceUrl).filter(Boolean)
    );

    // rotate: start from a random query so hunts differ across cycles
    const start = Math.floor(Math.random() * queries.length);
    for (let i = 0; i < queries.length; i++) {
      const q = queries[(start + i) % queries.length];
      try {
        const results = await searchYouTube(q, 8);
        await log(`البحث: "${q}" — ${results.length} نتائج`);
        const cand = results.find((v) => !imported.has(v.url) && v.durationSec >= 180 && v.durationSec <= 7200);
        if (!cand) continue;

        await db.tipsRun.update({
          where: { id: run.id },
          data: {
            stage: "download", sourceUrl: cand.url, title: cand.title, query: q,
            message: `كنحمل وأحلل: ${cand.title.slice(0, 60)}`,
          },
        });
        await log(`تحميل (⚡ YouTube): ${cand.title.slice(0, 80)}`);

        const r = await fetch(`${BASE}/api/youtube/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: cand.url, maxMinutes: Math.min(settings.hunterDownloadMinutes, 12), tips: true }),
        }).catch(() => null);
        if (r && r.ok) {
          const d = (await r.json().catch(() => ({}))) as { videoId?: string };
          if (d.videoId && (await waitForHandoff(d.videoId)) === "failed") {
            await log("فشل التحميل — كنجرب التالي");
            continue;
          }
          await db.tipsRun.update({
            where: { id: run.id },
            data: { status: "processing", stage: "pipeline", videoId: d.videoId ?? null, message: "كنتسناو تحليل TIPS…" },
          });
          await log("الاستيراد بدى ✅ — pipeline ديال TIPS أوتوماتيك");
          return { runId: run.id, ok: true };
        }
        const err = r ? await r.json().catch(() => ({})) : {};
        await log(`فشل الاستيراد: ${String(err.error ?? "").slice(0, 120)}`);
      } catch (e) {
        await log(`فشل البحث "${q}": ${(e as Error).message.slice(0, 120)}`);
      }
    }

    // ── Phase B: Kick channels playing GTA VI (missions/glitches live) ──
    const kickChans = (settings.tipsKickChannels || "").split(",").map((c) => c.trim()).filter(Boolean).slice(0, 10);
    const kickCands: { url: string; title: string; channel: string; durationSec: number }[] = [];
    for (const ch of kickChans) {
      try {
        const vods = await kickChannelVods(ch);
        for (const v of vods.slice(0, 5)) {
          if (!imported.has(v.url)) kickCands.push({ url: v.url, title: v.title, channel: ch, durationSec: v.durationSec });
        }
      } catch (e) {
        await log(`فشل البحث فـ Kick/${ch}: ${(e as Error).message.slice(0, 100)}`);
      }
    }
    kickCands.sort((a, b) => b.durationSec - a.durationSec);
    await log(`Kick: ${kickCands.length} VOD جديد من ${kickChans.length} قناة`);
    for (const cand of kickCands.slice(0, 2)) {
      await db.tipsRun.update({
        where: { id: run.id },
        data: { stage: "download", sourceUrl: cand.url, title: cand.title, channel: cand.channel, query: `kick:${cand.channel}`, message: `كنحمل: ${cand.title.slice(0, 60)}` },
      });
      await log(`تحميل (⚡ Kick/${cand.channel}): ${cand.title.slice(0, 80)}`);
      const r = await fetch(`${BASE}/api/youtube/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: cand.url, maxMinutes: settings.hunterDownloadMinutes, startMinutes: cand.durationSec > 1800 ? Math.floor(cand.durationSec * (0.25 + Math.random() * 0.35) / 60) : 0, tips: true }),
      }).catch(() => null);
      if (r && r.ok) {
        const d = (await r.json().catch(() => ({}))) as { videoId?: string };
        if (d.videoId && (await waitForHandoff(d.videoId)) === "failed") {
          await log("فشل التحميل — كنجرب التالي");
          continue;
        }
        await db.tipsRun.update({
          where: { id: run.id },
          data: { status: "processing", stage: "pipeline", videoId: d.videoId ?? null, message: "كنتسناو تحليل TIPS…" },
        });
        await log("الاستيراد بدى ✅ — pipeline ديال TIPS أوتوماتيك");
        return { runId: run.id, ok: true };
      }
      const err = r ? await r.json().catch(() => ({})) : {};
      await log(`فشل استيراد Kick: ${String(err.error ?? "").slice(0, 120)}`);
    }

    await db.tipsRun.update({ where: { id: run.id }, data: { status: "completed", stage: "done", message: "ماكاينش فيديو جديد مناسب — جرب من بعد" } });
    return { runId: run.id, ok: false };
  } catch (e) {
    await db.tipsRun.update({ where: { id: run.id }, data: { status: "failed", message: (e as Error).message } });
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

/* ── TIPS PIPELINE: probe → frames → GLM tips → cut → publish ─────────── */

export async function runTipsPipeline(videoId: string, jobId: string): Promise<void> {
  globalForTips.__gtaTips = jobId;
  const settings = await getSettings();
  try {
    ensureStorageDirs();
    await db.video.update({ where: { id: videoId }, data: { status: "processing" } });
    await updateJob(jobId, { status: "running", stage: "tips-probe", progress: 2, message: "🔧 TIPS: فحص الفيديو…", error: null });

    const video = await db.video.findUnique({ where: { id: videoId } });
    if (!video) throw new Error("Video not found");
    if (!fs.existsSync(video.path)) throw new Error(`الملف المصدر مفقود: ${video.path}`);
    const probe = await probeVideo(video.path);
    await updateJob(jobId, { stage: "tips-scenes", progress: 12, message: `🔧 TIPS: ${probe.durationSec.toFixed(0)}s — كنقلب على تغيرات المشاهد…` });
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
    await updateJob(jobId, { stage: "tips-frames", progress: 25, message: `🔧 ${candidates.length} لحظة مرشحة — كنستخرج الإطارات…` });

    const scored: { start: number; end: number; framePath: string; heuristic: number; glmScore: number | null; glmReason: string | null; final: number }[] = [];
    const batches: { index: number; framePath: string }[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const framePath = path.join(FRAMES_DIR, `${videoId}_t${i}.jpg`);
      await extractFrame(video.path, (c.start + c.end) / 2, framePath);
      const stats = await frameStats(framePath);
      const sceneDensity = sceneTimes.filter((s) => s >= c.start && s <= c.end).length / Math.max(1, c.end - c.start);
      // tips content: high scene changes (comparisons/glitches jump around), real gameplay colors
      const heuristic = Math.round(Math.min(50, sceneDensity * 25) + (stats.contrast > 0.25 ? 30 : 10) + (stats.brightness > 0.3 && stats.brightness < 0.75 ? 20 : 5));
      scored.push({ ...c, framePath, heuristic, glmScore: null, glmReason: null, final: heuristic });
      batches.push({ index: i, framePath });
      await updateJob(jobId, { stage: "tips-frames", progress: 25 + Math.round((i / candidates.length) * 25), message: `🔧 إطار ${i + 1}/${candidates.length}` });
    }

    if (settings.aiEnabled) {
      await updateJob(jobId, { stage: "tips-ai", progress: 55, message: `🔧 كنعيط لـ GLM (${settings.glmVisionModel}) باش يقيّم قيمة TIPS…` });
      const sample = batches
        .slice()
        .sort((a, b) => scored[b.index].heuristic - scored[a.index].heuristic)
        .slice(0, 6);
      const evals = await evaluateTipsFrames(sample, settings);
      if (evals) {
        for (const ev of evals) {
          const s = scored[ev.index];
          if (!s) continue;
          s.glmScore = ev.score;
          s.glmReason = ev.reason;
          s.final = Math.round(s.heuristic * 0.35 + ev.score * 0.65);
        }
        await updateJob(jobId, { stage: "tips-ai", progress: 66, message: `🔧 GLM قيّم ${evals.length} لحظة` });
      } else {
        await updateJob(jobId, { stage: "tips-ai", progress: 66, message: "🔧 GLM unavailable — heuristic only" });
      }
    }

    const topN = Math.max(1, Math.min(scored.length, settings.tipsMaxShorts || 4));
    const chosen = scored
      .slice()
      .filter((s) => s.final >= Math.min(settings.tipsMinScore, 90))
      .sort((a, b) => b.final - a.final)
      .slice(0, topN)
      .sort((a, b) => a.start - b.start);
    if (chosen.length === 0) {
      await db.video.update({ where: { id: videoId }, data: { status: "analyzed" } });
      await updateJob(jobId, { status: "completed", stage: "done", progress: 100, message: "🔧 ماكاينش لحظات TIPS كافية فهاد الفيديو (score واطي)" });
      return;
    }
    await updateJob(jobId, { stage: "tips-cut", progress: 72, message: `🔧 كنقص أفضل ${chosen.length} لحظة…` });

    await db.tipsClip.deleteMany({ where: { videoId } });
    let done = 0;
    for (const c of chosen) {
      const clipId = `${videoId}_t${c.start.toFixed(0)}s`;
      const clipPath = path.join(CLIPS_DIR, clipId + ".mp4");
      const thumbPath = path.join(THUMBS_DIR, clipId + ".jpg");
      try {
        await cutVerticalClip({
          srcPath: video.path,
          startSec: c.start,
          endSec: c.end,
          outPath: clipPath,
          watermarkText: "GTA VI TIPS",
          outputWidth: Math.min(settings.outputWidth, settings.outputHeight),
          outputHeight: Math.max(settings.outputWidth, settings.outputHeight),
          quality: settings.quality,
          subtitlesPath: null,
        });
        await extractThumbnail(clipPath, thumbPath);
        await db.tipsClip.create({
          data: {
            videoId, startSec: c.start, endSec: c.end, path: clipPath, thumbPath,
            score: c.final, glmReason: c.glmReason, status: "pending",
          },
        });
      } catch (err) {
        await updateJob(jobId, { stage: "tips-cut", message: `Clip ${c.start}s failed: ${(err as Error).message}` });
      }
      done++;
      await updateJob(jobId, { stage: "tips-cut", progress: 72 + Math.round((done / chosen.length) * 15), message: `🔧 كليب TIPS ${done}/${chosen.length}` });
    }

    // metadata (tips tone, Arabic, title-linted)
    const clips = await db.tipsClip.findMany({ where: { videoId } });
    for (const clip of clips) {
      const context =
        `كليب تعليمي/ترفيهي من GTA 6 ("${video.filename}")، ${Math.round(clip.endSec - clip.startSec)}s، يبدا فـ ${Math.round(clip.startSec)}s. ` +
        `نقطة القيمة ${Math.round(clip.score)}/100. ` +
        (clip.glmReason ? `النموذج لاحظ: ${clip.glmReason}.` : "");
      const meta = (await generateTipsMetadata(context, settings)) ?? FALLBACK_TIPS_METADATA;
      const { clampTitle } = await import("@/lib/titleLint");
      await db.tipsClip.update({
        where: { id: clip.id },
        data: { title: clampTitle(meta.title), description: meta.description, hashtags: JSON.stringify(meta.hashtags) },
      });
    }

    // auto-publish to the ISOLATED tips channel
    if (settings.tipsAutoPublish && tipsConnected(settings) && clips.length > 0) {
      await updateJob(jobId, { stage: "tips-publish", progress: 95, message: "🔧 كننشر على قناة GTA VI TIPS…" });
      for (const clip of clips) {
        if (clip.score < settings.tipsMinScore) continue;
        try {
          let tags: string[] = [];
          try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
          if (!tags.includes("#Shorts")) tags.push("#Shorts");
          const { youtubeId } = await publishShortCreds(tipsCreds(settings), {
            filePath: clip.path,
            title: clip.title || "GTA 6 TIPS 🔧",
            description: `${clip.description || clip.title}\n\n${tags.join(" ")}`,
            tags: tags.map((t) => t.replace(/^#/, "")),
            privacy: settings.tipsYtPrivacy,
          });
          await db.tipsClip.update({ where: { id: clip.id }, data: { youtubeId, publishedAt: new Date(), status: "approved" } });
          await db.tipsRun.updateMany({
            where: { status: { in: ["running", "processing"] } },
            data: { published: { increment: 1 } },
          }).catch(() => undefined);
        } catch (pubErr) {
          await updateJob(jobId, { stage: "tips-publish", message: `فشل نشر ${clip.id}: ${(pubErr as Error).message.slice(0, 200)}` });
        }
      }
    } else {
      await db.tipsClip.updateMany({ where: { videoId, status: "pending" }, data: { status: "approved" } });
      if (!tipsConnected(settings)) {
        await updateJob(jobId, { stage: "tips-publish", message: "🔧 القناة ديال TIPS ماشي مربوطة — الكليبات محفوظين ومنشورين منين تربطها" });
      }
    }

    await db.video.update({ where: { id: videoId }, data: { status: "analyzed" } });
    await updateJob(jobId, {
      status: "completed", stage: "done", progress: 100,
      message: `🔧 TIPS كمل: ${clips.length} كليب على قناة GTA VI TIPS`,
    });
  } catch (err) {
    const message = (err as Error).message ?? "Unknown tips pipeline error";
    await db.video.update({ where: { id: videoId }, data: { status: "failed" } }).catch(() => undefined);
    await updateJob(jobId, { status: "failed", stage: "error", error: message, message: `Tips pipeline failed: ${message}` }).catch(() => undefined);
  } finally {
    globalForTips.__gtaTips = null;
  }
}

export function startTips(videoId: string, jobId: string): void {
  void runTipsPipeline(videoId, jobId).catch((err) => {
    console.error("[tips] unhandled:", err);
    globalForTips.__gtaTips = null;
  });
}

/** Publishes due scheduled tips clips (called by /api/tips tick). */
export async function tipsTick(): Promise<{ processed: number; results: { id: string; title: string; ok: boolean; url?: string; error?: string }[] }> {
  const now = new Date();
  const due = await db.tipsClip.findMany({
    where: { scheduledAt: { not: null, lte: now }, youtubeId: null },
    orderBy: { scheduledAt: "asc" },
  });
  const results: { id: string; title: string; ok: boolean; url?: string; error?: string }[] = [];
  if (due.length === 0) return { processed: 0, results };
  const settings = await getSettings();
  for (const clip of due) {
    try {
      if (!tipsConnected(settings)) throw new Error("قناة TIPS ماشي مربوطة");
      let tags: string[] = [];
      try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
      if (!tags.includes("#Shorts")) tags.push("#Shorts");
      const { youtubeId } = await publishShortCreds(tipsCreds(settings), {
        filePath: clip.path,
        title: clip.title || "GTA 6 TIPS 🔧",
        description: `${clip.description || clip.title}\n\n${tags.join(" ")}`,
        tags: tags.map((t) => t.replace(/^#/, "")),
        privacy: settings.tipsYtPrivacy,
      });
      await db.tipsClip.update({ where: { id: clip.id }, data: { youtubeId, publishedAt: new Date(), scheduledAt: null, status: "approved" } });
      results.push({ id: clip.id, title: clip.title, ok: true, url: `https://youtube.com/shorts/${youtubeId}` });
    } catch (err) {
      const msg = (err as Error).message;
      if (msg.includes("exceeded the number of videos")) {
        const next = new Date();
        next.setDate(next.getDate() + 1);
        next.setHours(9, 20, 0, 0);
        await db.tipsClip.update({ where: { id: clip.id }, data: { scheduledAt: next } }).catch(() => undefined);
        results.push({ id: clip.id, title: clip.title, ok: false, error: `quota وصل — تلغى لـ ${next.toISOString()}` });
      } else {
        results.push({ id: clip.id, title: clip.title, ok: false, error: msg.slice(0, 200) });
      }
    }
  }
  return { processed: due.length, results };
}
