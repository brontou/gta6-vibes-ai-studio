import { db } from "@/lib/db";
import { getSettings, type StudioSettings } from "@/lib/settings";
import {
  CLIPS_DIR, THUMBS_DIR, FRAMES_DIR, ensureStorageDirs,
  probeVideo, detectScenes, extractFrame, frameStats,
  cutVerticalClip, extractThumbnail,
} from "@/lib/ffmpeg";
import { evaluateWildFrames, generateWildMetadata, FALLBACK_WILD_METADATA } from "@/lib/glm";
import { publishShortCreds, credsConnected, credsChannel, type YtCreds } from "@/lib/youtubePublish";
import { romanceCreds } from "@/lib/romance";
import { twitchChannelVods } from "@/lib/twitch";
import { KOFI_LINE } from "@/lib/boost";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

const execAsync = promisify(exec);
const BASE = process.env.APP_BASE_URL || "http://localhost:3000";

/* ── GTA 6 WILD (channel #4): crazy / epic / funny moments.
 *  Fully isolated module — own hunts, own GLM prompts, own clips table,
 *  own YouTube channel. Like Romance + TIPS, but for wild moments.
 * ──────────────────────────────────────────────────────────────────── */

/* ── busy lock (independent from main + romance + tips pipelines) ────── */

const globalForWild = globalThis as unknown as { __gtaWild?: string | null };

export function wildBusy(): boolean {
  return !!globalForWild.__gtaWild;
}

async function updateJob(jobId: string, patch: Partial<{ stage: string; progress: number; message: string; status: string; error: string | null }>) {
  await db.job.update({ where: { id: jobId }, data: { ...patch } }).catch(() => undefined);
}

/* ── wild channel creds ────────────────────────────────────────────────
 *  User decision: the romance-named channel is the one I manage freely —
 *  it does NOT have to publish romance content. So when the dedicated
 *  WILD creds are empty, WILD falls back to the romance channel creds
 *  and publishes GTA WILD shorts there.
 * ──────────────────────────────────────────────────────────────────── */

export function wildCreds(s: StudioSettings): YtCreds {
  if (s.wildYtClientId && s.wildYtClientSecret && s.wildYtRefreshToken) {
    return {
      clientId: s.wildYtClientId,
      clientSecret: s.wildYtClientSecret,
      refreshToken: s.wildYtRefreshToken,
    };
  }
  // fallback → the romance-named channel (full autonomy granted by owner)
  return romanceCreds(s);
}

export function wildConnected(s: StudioSettings): boolean {
  return credsConnected(wildCreds(s));
}

export async function wildChannelInfo(s: StudioSettings): Promise<{ id: string; title: string; thumb: string; connected: boolean }> {
  if (!wildConnected(s)) return { id: "", title: "", thumb: "", connected: false };
  try {
    const ch = await credsChannel(wildCreds(s));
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

/* ── Kick VOD discovery (works on this IP, unlike YouTube downloads) ──── */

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

/* ── one wild hunt cycle: YouTube queries → Kick → Twitch → import ───── */

export async function runWildSearchCycle(settings: StudioSettings): Promise<{ runId: string; ok: boolean }> {
  const run = await db.wildRun.create({
    data: { status: "running", stage: "search", message: "كنقلب على المطاردات والفشل المضحك واللحظات المجنونة…" },
  });
  const log = async (msg: string) => {
    const r = await db.wildRun.findUnique({ where: { id: run.id } });
    const arr: { ts: string; msg: string }[] = JSON.parse(r?.log || "[]");
    arr.push({ ts: new Date().toISOString(), msg });
    await db.wildRun.update({ where: { id: run.id }, data: { log: JSON.stringify(arr.slice(-60)) } }).catch(() => undefined);
  };
  try {
    const queries: string[] = (() => {
      try { return JSON.parse(settings.wildQueries || "[]"); } catch { return []; }
    })().filter((q) => typeof q === "string" && q.trim());
    if (queries.length === 0) {
      await db.wildRun.update({ where: { id: run.id }, data: { status: "failed", message: "ماكاينش كلمات مفتاحية فالإعدادات" } });
      return { runId: run.id, ok: false };
    }

    const imported = new Set(
      (await db.video.findMany({ select: { sourceUrl: true } })).map((v) => v.sourceUrl).filter(Boolean)
    );

    // Phase A: rotate queries so hunts differ across cycles
    const start = Math.floor(Math.random() * queries.length);
    for (let i = 0; i < queries.length; i++) {
      const q = queries[(start + i) % queries.length];
      try {
        const results = await searchYouTube(q, 8);
        await log(`البحث: "${q}" — ${results.length} نتائج`);
        const cand = results.find((v) => !imported.has(v.url) && v.durationSec >= 180 && v.durationSec <= 7200);
        if (!cand) continue;

        await db.wildRun.update({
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
          body: JSON.stringify({ url: cand.url, maxMinutes: Math.min(settings.hunterDownloadMinutes, 12), wild: true }),
        }).catch(() => null);
        if (r && r.ok) {
          const d = (await r.json().catch(() => ({}))) as { videoId?: string };
          if (d.videoId && (await waitForHandoff(d.videoId)) === "failed") {
            await log("فشل التحميل — كنجرب التالي");
            continue;
          }
          await db.wildRun.update({
            where: { id: run.id },
            data: { status: "processing", stage: "pipeline", videoId: d.videoId ?? null, message: "كنتسناو تحليل WILD…" },
          });
          await log("الاستيراد بدى ✅ — pipeline ديال WILD أوتوماتيك");
          return { runId: run.id, ok: true };
        }
        const err = r ? await r.json().catch(() => ({})) : {};
        await log(`فشل الاستيراد: ${String(err.error ?? "").slice(0, 120)}`);
      } catch (e) {
        await log(`فشل البحث "${q}": ${(e as Error).message.slice(0, 120)}`);
      }
    }

    // ── Phase B+C: Kick + Twitch channels streaming GTA 6 ──
    // (Kick + Twitch downloads work from this IP; YouTube bot-checks it)
    const kickChans = (settings.wildKickChannels || "").split(",").map((c) => c.trim()).filter(Boolean).slice(0, 10);
    const twitchChans = (settings.wildTwitchChannels || "").split(",").map((c) => c.trim()).filter(Boolean).slice(0, 10);
    const streamCands: { url: string; title: string; channel: string; durationSec: number }[] = [];
    for (const ch of kickChans) {
      try {
        const vods = await kickChannelVods(ch);
        for (const v of vods.slice(0, 5)) {
          if (!imported.has(v.url)) streamCands.push({ url: v.url, title: v.title, channel: `kick/${ch}`, durationSec: v.durationSec });
        }
      } catch (e) {
        await log(`فشل البحث فـ Kick/${ch}: ${(e as Error).message.slice(0, 100)}`);
      }
    }
    for (const ch of twitchChans) {
      try {
        const vods = await twitchChannelVods(ch);
        for (const v of vods.slice(0, 5)) {
          if (!imported.has(v.url)) streamCands.push({ url: v.url, title: v.title, channel: `twitch/${ch}`, durationSec: v.durationSec });
        }
      } catch (e) {
        await log(`فشل البحث فـ Twitch/${ch}: ${(e as Error).message.slice(0, 100)}`);
      }
    }
    // Topic filter is configurable: "gta" = GTA-only (old behaviour),
    // "any" (default now) = universal content — useful or entertaining,
    // anything that can go viral for a general audience.
    // Even in "any" mode, boring formats (watch-alongs, movie streams,
    // reactions, podcasts, just-chatting) are demoted — they cut poorly
    // into Shorts and never hit 1k views.
    const GTA_RE = /gta|grand theft auto|vi\b|online/i;
    const BORING_RE = /watch(ing)?|movie|film|react|reaction|podcast|just chatting|irl|unboxing|asmr|tutorial|study|documentary/i;
    const FUN_RE = /funny|fail|clutch|insane|epic|rage|highlight|speedrun|1v| clutch |ace|world record|wtf|chaos|lucky/i;
    const candidates = (settings.wildTopic === "gta")
      ? streamCands.filter((v) => GTA_RE.test(v.title))
      : streamCands;
    const onTopic = candidates.filter((v) => !BORING_RE.test(v.title));
    const fun = onTopic.filter((v) => FUN_RE.test(v.title));
    // rank: fun-titled first, then other non-boring, then everything else
    const pool = fun.length > 0 ? fun : onTopic.length > 0 ? onTopic : candidates;
    pool.sort((a, b) => b.durationSec - a.durationSec);
    await log(`Kick+Twitch: ${streamCands.length} VOD جديد — موضوع: ${settings.wildTopic === "gta" ? `${onTopic.length} على GTA` : "عام"} — ممتع: ${fun.length}، مسحوب: ${onTopic.length} (${pool.length} فـ الpool)`);
    for (const cand of pool.slice(0, 2)) {
      await db.wildRun.update({
        where: { id: run.id },
        data: { stage: "download", sourceUrl: cand.url, title: cand.title, channel: cand.channel, query: cand.channel, message: `كنحمل: ${cand.title.slice(0, 60)}` },
      });
      await log(`تحميل (⚡ ${cand.channel}): ${cand.title.slice(0, 80)}`);
      const r = await fetch(`${BASE}/api/youtube/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: cand.url, maxMinutes: settings.hunterDownloadMinutes, startMinutes: cand.durationSec > 1800 ? Math.floor(cand.durationSec * (0.25 + Math.random() * 0.35) / 60) : 0, wild: true }),
      }).catch(() => null);
      if (r && r.ok) {
        const d = (await r.json().catch(() => ({}))) as { videoId?: string };
        if (d.videoId && (await waitForHandoff(d.videoId)) === "failed") {
          await log("فشل التحميل — كنجرب التالي");
          continue;
        }
        await db.wildRun.update({
          where: { id: run.id },
          data: { status: "processing", stage: "pipeline", videoId: d.videoId ?? null, message: "كنتسناو تحليل WILD…" },
        });
        await log("الاستيراد بدى ✅ — pipeline ديال WILD أوتوماتيك");
        return { runId: run.id, ok: true };
      }
      const err = r ? await r.json().catch(() => ({})) : {};
      await log(`فشل استيراد ${cand.channel}: ${String(err.error ?? "").slice(0, 120)}`);
    }

    await db.wildRun.update({ where: { id: run.id }, data: { status: "completed", stage: "done", message: "ماكاينش فيديو جديد مناسب — جرب من بعد" } });
    return { runId: run.id, ok: false };
  } catch (e) {
    await db.wildRun.update({ where: { id: run.id }, data: { status: "failed", message: (e as Error).message } });
    return { runId: run.id, ok: false };
  }
}

/* ── wait until import hands off to a pipeline (or fails) ─────────────── */
async function waitForHandoff(videoId: string, timeoutMs = 240_000): Promise<"ok" | "failed"> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const jobs = await db.job.findMany({ where: { videoId }, orderBy: { createdAt: "desc" }, take: 3 });
    if (jobs.some((j) => j.status === "failed")) return "failed";
    const pipe = jobs.find((j) => ["wild", "romance", "tips", "pipeline"].includes(j.kind));
    if (pipe && (pipe.status === "running" || pipe.status === "queued")) return "ok";
    await new Promise((r) => setTimeout(r, 5000));
  }
  return "failed";
}

/* ── WILD PIPELINE: probe → frames → GLM wild → cut → publish ────────── */

export async function runWildPipeline(videoId: string, jobId: string): Promise<void> {
  globalForWild.__gtaWild = jobId;
  const settings = await getSettings();
  try {
    ensureStorageDirs();
    await db.video.update({ where: { id: videoId }, data: { status: "processing" } });
    await updateJob(jobId, { status: "running", stage: "wild-probe", progress: 2, message: "💥 WILD: فحص الفيديو…", error: null });

    const video = await db.video.findUnique({ where: { id: videoId } });
    if (!video) throw new Error("Video not found");
    if (!fs.existsSync(video.path)) throw new Error(`الملف المصدر مفقود: ${video.path}`);
    const probe = await probeVideo(video.path);
    await updateJob(jobId, { stage: "wild-scenes", progress: 12, message: `💥 WILD: ${probe.durationSec.toFixed(0)}s — كنقلب على تغيرات المشاهد…` });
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
    await updateJob(jobId, { stage: "wild-frames", progress: 25, message: `💥 ${candidates.length} لحظة مرشحة — كنستخرج الإطارات…` });

    const scored: { start: number; end: number; framePath: string; heuristic: number; glmScore: number | null; glmReason: string | null; final: number }[] = [];
    const batches: { index: number; framePath: string }[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const framePath = path.join(FRAMES_DIR, `${videoId}_w${i}.jpg`);
      await extractFrame(video.path, (c.start + c.end) / 2, framePath);
      const stats = await frameStats(framePath);
      const sceneDensity = sceneTimes.filter((s) => s >= c.start && s <= c.end).length / Math.max(1, c.end - c.start);
      // wild content: chaos = many scene changes, motion, saturated colors (explosions/chases)
      const heuristic = Math.round(Math.min(50, sceneDensity * 30) + (stats.contrast > 0.3 ? 30 : 10) + (stats.brightness > 0.25 && stats.brightness < 0.8 ? 20 : 5));
      scored.push({ ...c, framePath, heuristic, glmScore: null, glmReason: null, final: heuristic });
      batches.push({ index: i, framePath });
      await updateJob(jobId, { stage: "wild-frames", progress: 25 + Math.round((i / candidates.length) * 25), message: `💥 إطار ${i + 1}/${candidates.length}` });
    }

    if (settings.aiEnabled) {
      await updateJob(jobId, { stage: "wild-ai", progress: 55, message: `💥 كنعيط لـ GLM (${settings.glmVisionModel}) باش يقيّم قيمة اللحظات المجنونة…` });
      const sample = batches
        .slice()
        .sort((a, b) => scored[b.index].heuristic - scored[a.index].heuristic)
        .slice(0, 6);
      const evals = await evaluateWildFrames(sample, settings);
      if (evals) {
        for (const ev of evals) {
          const s = scored[ev.index];
          if (!s) continue;
          s.glmScore = ev.score;
          s.glmReason = ev.reason;
          s.final = Math.round(s.heuristic * 0.35 + ev.score * 0.65);
        }
        await updateJob(jobId, { stage: "wild-ai", progress: 66, message: `💥 GLM قيّم ${evals.length} لحظة` });
      } else {
        await updateJob(jobId, { stage: "wild-ai", progress: 66, message: "💥 GLM unavailable — heuristic only" });
      }
    }

    const topN = Math.max(1, Math.min(scored.length, settings.wildMaxShorts || 4));
    const chosen = scored
      .slice()
      .filter((s) => s.final >= Math.min(settings.wildMinScore, 90))
      .sort((a, b) => b.final - a.final)
      .slice(0, topN)
      .sort((a, b) => a.start - b.start);
    if (chosen.length === 0) {
      await db.video.update({ where: { id: videoId }, data: { status: "analyzed" } });
      await updateJob(jobId, { status: "completed", stage: "done", progress: 100, message: "💥 ماكاينش لحظات مجنونة كافية فهاد الفيديو (score واطي)" });
      return;
    }
    await updateJob(jobId, { stage: "wild-cut", progress: 72, message: `💥 كنقص أفضل ${chosen.length} لحظة…` });

    await db.wildClip.deleteMany({ where: { videoId } });
    let done = 0;
    for (const c of chosen) {
      const clipId = `${videoId}_w${c.start.toFixed(0)}s`;
      const clipPath = path.join(CLIPS_DIR, clipId + ".mp4");
      const thumbPath = path.join(THUMBS_DIR, clipId + ".jpg");
      try {
        await cutVerticalClip({
          srcPath: video.path,
          startSec: c.start,
          endSec: c.end,
          outPath: clipPath,
          watermarkText: "VIBES",
          outputWidth: Math.min(settings.outputWidth, settings.outputHeight),
          outputHeight: Math.max(settings.outputWidth, settings.outputHeight),
          quality: settings.quality,
          subtitlesPath: null,
        });
        await extractThumbnail(clipPath, thumbPath);
        await db.wildClip.create({
          data: {
            videoId, startSec: c.start, endSec: c.end, path: clipPath, thumbPath,
            score: c.final, glmReason: c.glmReason, status: "pending",
          },
        });
      } catch (err) {
        await updateJob(jobId, { stage: "wild-cut", message: `Clip ${c.start}s failed: ${(err as Error).message}` });
      }
      done++;
      await updateJob(jobId, { stage: "wild-cut", progress: 72 + Math.round((done / chosen.length) * 15), message: `💥 كليب WILD ${done}/${chosen.length}` });
    }

    // metadata (wild tone, Arabic Darija, title-linted) — wording adapts:
    // GTA clips keep the GTA framing, general VODs get universal framing.
    const clips = await db.wildClip.findMany({ where: { videoId } });
    const isGtaSource = GTA_RE.test(video.title || "") || GTA_RE.test(video.filename || "");
    for (const clip of clips) {
      const topicLabel = isGtaSource ? "GTA" : "بث مباشر / قيمنق";
      const context =
        `كليب ترفيهي من ${topicLabel} ("${video.filename}")، ${Math.round(clip.endSec - clip.startSec)}s، يبدا فـ ${Math.round(clip.startSec)}s. ` +
        `نقطة الجنون/الإثارة ${Math.round(clip.score)}/100. ` +
        (clip.glmReason ? `النموذج لاحظ: ${clip.glmReason}.` : "");
      const meta = (await generateWildMetadata(context, settings)) ?? FALLBACK_WILD_METADATA;
      const { clampTitle } = await import("@/lib/titleLint");
      await db.wildClip.update({
        where: { id: clip.id },
        data: { title: clampTitle(meta.title), description: meta.description, hashtags: JSON.stringify(meta.hashtags) },
      });
    }

    // auto-publish to the ISOLATED wild channel
    if (settings.wildAutoPublish && wildConnected(settings) && clips.length > 0) {
      await updateJob(jobId, { stage: "wild-publish", progress: 95, message: "💥 كننشر على القناة…" });
      for (const clip of clips) {
        if (clip.score < settings.wildMinScore) continue;
        try {
          let tags: string[] = [];
          try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
          if (!tags.includes("#Shorts")) tags.push("#Shorts");
          const { youtubeId } = await publishShortCreds(wildCreds(settings), {
            filePath: clip.path,
            title: clip.title || "لحظة ما كنتسناهاش 💥",
            description: `${clip.description || clip.title}\n\n${KOFI_LINE}\n\n${tags.join(" ")}`,
            tags: tags.map((t) => t.replace(/^#/, "")),
            privacy: settings.wildYtPrivacy,
          });
          await db.wildClip.update({ where: { id: clip.id }, data: { youtubeId, publishedAt: new Date(), status: "approved" } });
          await db.wildRun.updateMany({
            where: { status: { in: ["running", "processing"] } },
            data: { published: { increment: 1 } },
          }).catch(() => undefined);
        } catch (pubErr) {
          await updateJob(jobId, { stage: "wild-publish", message: `فشل نشر ${clip.id}: ${(pubErr as Error).message.slice(0, 200)}` });
        }
      }
    } else {
      await db.wildClip.updateMany({ where: { videoId, status: "pending" }, data: { status: "approved" } });
      if (!wildConnected(settings)) {
        await updateJob(jobId, { stage: "wild-publish", message: "💥 القناة ديال WILD ماشي مربوطة — الكليبات محفوظين وينشرو منين تربطها" });
      }
    }

    await db.video.update({ where: { id: videoId }, data: { status: "analyzed" } });
    await updateJob(jobId, {
      status: "completed", stage: "done", progress: 100,
      message: `💥 WILD كمل: ${clips.length} كليب`,
    });
  } catch (err) {
    const message = (err as Error).message ?? "Unknown wild pipeline error";
    await db.video.update({ where: { id: videoId }, data: { status: "failed" } }).catch(() => undefined);
    await updateJob(jobId, { status: "failed", stage: "error", error: message, message: `Wild pipeline failed: ${message}` }).catch(() => undefined);
  } finally {
    globalForWild.__gtaWild = null;
  }
}

export function startWild(videoId: string, jobId: string): void {
  void runWildPipeline(videoId, jobId).catch((err) => {
    console.error("[wild] unhandled:", err);
    globalForWild.__gtaWild = null;
  });
}

/** Publishes due scheduled wild clips (called by /api/wild tick). */
export async function wildTick(): Promise<{ processed: number; results: { id: string; title: string; ok: boolean; url?: string; error?: string }[] }> {
  const now = new Date();
  const due = await db.wildClip.findMany({
    where: { scheduledAt: { not: null, lte: now }, youtubeId: null },
    orderBy: { scheduledAt: "asc" },
  });
  const results: { id: string; title: string; ok: boolean; url?: string; error?: string }[] = [];
  if (due.length === 0) return { processed: 0, results };
  const settings = await getSettings();
  for (const clip of due) {
    try {
      if (!wildConnected(settings)) throw new Error("قناة WILD ماشي مربوطة");
      let tags: string[] = [];
      try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
      if (!tags.includes("#Shorts")) tags.push("#Shorts");
      const { youtubeId } = await publishShortCreds(wildCreds(settings), {
        filePath: clip.path,
        title: clip.title || "لحظة ما كنتسناهاش 💥",
        description: `${clip.description || clip.title}\n\n${KOFI_LINE}\n\n${tags.join(" ")}`,
        tags: tags.map((t) => t.replace(/^#/, "")),
        privacy: settings.wildYtPrivacy,
      });
      await db.wildClip.update({ where: { id: clip.id }, data: { youtubeId, publishedAt: new Date(), scheduledAt: null, status: "approved" } });
      results.push({ id: clip.id, title: clip.title, ok: true, url: `https://youtube.com/shorts/${youtubeId}` });
    } catch (err) {
      const msg = (err as Error).message;
      if (msg.includes("exceeded the number of videos")) {
        const next = new Date();
        next.setDate(next.getDate() + 1);
        next.setHours(9, 20, 0, 0);
        await db.wildClip.update({ where: { id: clip.id }, data: { scheduledAt: next } }).catch(() => undefined);
        results.push({ id: clip.id, title: clip.title, ok: false, error: `quota وصل — تلغى لـ ${next.toISOString()}` });
      } else {
        results.push({ id: clip.id, title: clip.title, ok: false, error: msg.slice(0, 200) });
      }
    }
  }
  return { processed: due.length, results };
}
