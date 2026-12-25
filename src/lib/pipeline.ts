import { db } from "@/lib/db";
import { getSettings } from "./settings";
import {
  detectScenes, extractFrame, extractThumbnail, frameStats,
  cutVerticalClip, probeVideo, CLIPS_DIR, FRAMES_DIR, THUMBS_DIR, TMP_DIR,
} from "./ffmpeg";
import { evaluateFrames, generateMetadata, FALLBACK_METADATA } from "./glm";
import { publishShort, ytConnected } from "./youtubePublish";
import { ensureLocalVideo, storageConfigured, queueStorageUpload } from "./storage";
import { queueTcseUpload, ensureClipFileForPublish, afterPublishCleanup } from "./tcse/engine";
import { assertNotKilled, clearKillGen, currentKillGen } from "./kill";
import { getTranscript } from "./transcribe";
import { writeClipAss, snapStartToSentence } from "./captions";
import fs from "fs";

/**
 * Automated highlight pipeline:
 *
 * IMPORT → CHUNK → SCENE DETECT → FRAME EXTRACTION → GLM EVALUATION (optional)
 * → HEURISTIC + AI SCORE FUSION → NON-OVERLAPPING SELECTION → FFMPEG CUT
 * → 9:16 REFRAME + BRANDING → METADATA GENERATION → USER APPROVAL QUEUE
 *
 * GLM only ever receives SAMPLED FRAMES — never the full video — and all
 * results are labelled accordingly.
 */

export interface StageLogEntry {
  stage: string;
  progress: number;
  message: string;
  ts: string;
}

// One pipeline at a time (module-level singleton, survives HMR)
const globalForQueue = globalThis as unknown as { __gtaQueue?: string | null };

function isBusy(): boolean {
  return !!globalForQueue.__gtaQueue;
}

async function updateJob(jobId: string, patch: Partial<{ stage: string; progress: number; message: string; status: string; error: string | null; stagesLogAppend: StageLogEntry }>) {
  const data: Record<string, unknown> = { ...patch };
  delete data.stagesLogAppend;
  if (patch.stagesLogAppend) {
    const job = await db.job.findUnique({ where: { id: jobId } });
    const log: StageLogEntry[] = job ? JSON.parse(job.stagesLog) : [];
    log.push(patch.stagesLogAppend);
    data.stagesLog = JSON.stringify(log.slice(-100));
  }
  await db.job.update({ where: { id: jobId }, data });
  // 🖥️ mirror every pipeline event into the server terminal feed
  const { termLog } = await import("@/lib/term");
  if (patch.message) termLog(patch.stage || "pipeline", patch.message, patch.status === "failed" ? "err" : patch.status === "completed" ? "ok" : "info");
}

function heuristicScore(stats: { brightness: number; contrast: number }, sceneDensity: number): number {
  // contrast (visual chaos) is the strongest signal, then scene changes,
  // then non-flat brightness (very dark or blown-out frames are boring)
  const contrastScore = Math.min(1, stats.contrast / 0.22) * 55;
  const sceneScore = Math.min(1, sceneDensity / 0.35) * 30;
  const brightnessScore = (1 - Math.abs(stats.brightness - 0.5) * 2) * 15;
  return Math.round(contrastScore + sceneScore + brightnessScore);
}

export async function runPipeline(videoId: string, jobId: string): Promise<void> {
  if (isBusy()) throw new Error("Pipeline is busy processing another video");
  globalForQueue.__gtaQueue = jobId;
  const killGen = currentKillGen();
  clearKillGen(); // fresh task — cancel any pending kill request
  const settings = await getSettings();
  try {
    // Safety: recreate every storage dir (sandbox restarts may wipe empty dirs)
    (await import("@/lib/ffmpeg")).ensureStorageDirs();
    assertNotKilled(killGen);
    await db.video.update({ where: { id: videoId }, data: { status: "processing" } });
    await updateJob(jobId, { status: "running", stage: "probe", progress: 2, message: "Probing video metadata…", error: null });

    const video = await db.video.findUnique({ where: { id: videoId } });
    if (!video) throw new Error("Video not found");
    // Source may live only in R2 (local copy cleaned after a previous upload)
    // — fetch it back into the local workspace before FFmpeg touches it.
    video.path = await ensureLocalVideo(videoId);
    await db.video.update({ where: { id: videoId }, data: { path: video.path } });
    const probe = await probeVideo(video.path);
    await db.video.update({
      where: { id: videoId },
      data: { durationSec: probe.durationSec, width: probe.width, height: probe.height, fps: probe.fps },
    });
    await updateJob(jobId, {
      stage: "chunk", progress: 8,
      message: `Probed: ${probe.durationSec.toFixed(0)}s @ ${probe.width}x${probe.height}. Chunking into ${Math.ceil(probe.durationSec / settings.chunkSeconds)} × ${settings.chunkSeconds}s chunks…`,
      stagesLogAppend: { stage: "chunk", progress: 8, message: "Video split into logical chunks", ts: new Date().toISOString() },
    });

    // ── SCENE DETECTION ────────────────────────────────────────────────
    await updateJob(jobId, { stage: "scenes", progress: 15, message: "Detecting scene changes with FFmpeg…" });
    const sceneTimes = await detectScenes(video.path, settings.sceneThreshold, probe.durationSec);
    await updateJob(jobId, {
      stage: "scenes", progress: 30,
      message: `Found ${sceneTimes.length} scene-change marks.`,
      stagesLogAppend: { stage: "scenes", progress: 30, message: `${sceneTimes.length} scene changes detected`, ts: new Date().toISOString() },
    });

    // ── CANDIDATE GENERATION (Shorts-safe: hard cap at 60s) ────────────
    // YouTube Shorts eligibility: vertical video + duration ≤ 60s (classic,
    // safest limit). Segments are clamped so every clip is Shorts-eligible.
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
    if (candidates.length === 0) {
      candidates.push({ start: 0, end: Math.min(clipLen, probe.durationSec) });
    }
    await updateJob(jobId, {
      stage: "frames", progress: 35,
      message: `Generated ${candidates.length} candidate moments.`,
    });

    // ── FRAME EXTRACTION + HEURISTIC SCORING ───────────────────────────
    const scored: {
      dbId: string;
      start: number; end: number; framePath: string;
      heuristic: number; glmScore: number | null; glmReason: string | null; final: number;
    }[] = [];
    const frameBatches: { index: number; framePath: string }[] = [];

    await db.candidate.deleteMany({ where: { videoId } });

    for (let i = 0; i < candidates.length; i++) {
      assertNotKilled(killGen);
      const c = candidates[i];
      const mid = (c.start + c.end) / 2;
      const framePath = `${FRAMES_DIR}/${videoId}_c${i}.jpg`;
      await extractFrame(video.path, mid, framePath);
      const stats = await frameStats(framePath);
      const sceneDensity = sceneTimes.filter((s) => s >= c.start && s <= c.end).length / Math.max(1, c.end - c.start);
      const heuristic = heuristicScore(stats, sceneDensity);
      const rec = await db.candidate.create({
        data: {
          videoId, startSec: c.start, endSec: c.end, framePath,
          heuristicScore: heuristic, finalScore: heuristic,
        },
      });
      scored.push({ dbId: rec.id, ...c, framePath, heuristic, glmScore: null, glmReason: null, final: heuristic });
      frameBatches.push({ index: i, framePath });
      const pct = 35 + Math.round((i / candidates.length) * 20);
      await updateJob(jobId, { stage: "frames", progress: pct, message: `Extracted & scored frame ${i + 1}/${candidates.length} (heuristic ${heuristic})` });
    }

    // ── GLM VISION EVALUATION (sampled frames only) ────────────────────
    if (settings.aiEnabled) {
      await updateJob(jobId, {
        stage: "ai", progress: 58,
        message: `Sending ${Math.min(frameBatches.length, 6)} sampled frames to GLM vision (${settings.glmVisionModel})…`,
      });
      const sample = frameBatches
        .slice()
        .sort((a, b) => scored[b.index].heuristic - scored[a.index].heuristic)
        .slice(0, 6);
      const evals = await evaluateFrames(sample, settings);
      if (evals) {
        for (const ev of evals) {
          const s = scored[ev.index];
          if (!s) continue;
          s.glmScore = ev.score;
          s.glmReason = ev.reason;
          s.final = Math.round(s.heuristic * 0.4 + ev.score * 0.6);
          await db.candidate.update({
            where: { id: s.dbId },
            data: { glmScore: ev.score, glmReason: ev.reason, finalScore: s.final },
          }).catch(() => undefined);
        }
        await updateJob(jobId, {
          stage: "ai", progress: 66,
          message: `GLM vision scored ${evals.length} frames (sampled frames only — not full-video analysis).`,
          stagesLogAppend: { stage: "ai", progress: 66, message: `GLM evaluated ${evals.length} sampled frames`, ts: new Date().toISOString() },
        });
      } else {
        await updateJob(jobId, {
          stage: "ai", progress: 66,
          message: "GLM vision unavailable — using heuristic scores only.",
          stagesLogAppend: { stage: "ai", progress: 66, message: "AI unavailable, heuristic fallback used", ts: new Date().toISOString() },
        });
      }
    }

    // ── CUT TOP-N SEGMENTS — render only the best maxClips segments
    // (rendering all 74 takes hours; maxClips keeps the pipeline fast) ────
    await updateJob(jobId, { stage: "select", progress: 70, message: `Selecting the best ${settings.maxClips} of ${scored.length} segments…` });
    const topN = Math.max(1, Math.min(scored.length, settings.maxClips || 10));
    const chosen = scored
      .slice()
      .sort((a, b) => (b.final ?? b.heuristic) - (a.final ?? a.heuristic))
      .slice(0, topN)
      .sort((a, b) => a.start - b.start);
    await db.candidate.updateMany({
      where: { videoId },
      data: { selected: false },
    });
    await db.candidate.updateMany({
      where: { videoId, startSec: { in: chosen.map((c) => c.start) } },
      data: { selected: true },
    });
    await updateJob(jobId, {
      stage: "cut", progress: 75,
      message: `Cutting all ${chosen.length} segments with FFmpeg…`,
      stagesLogAppend: { stage: "select", progress: 75, message: `${chosen.length} segments (all, no selection)`, ts: new Date().toISOString() },
    });

    // ── CUT + 9:16 + BRANDING ──────────────────────────────────────────
    // 🎬 Clips Kitty upgrade: one cached whisper pass powers word-synced
    // captions + sentence-boundary start fitting for every clip.
    let transcript: Awaited<ReturnType<typeof getTranscript>> = null;
    if (settings.captionsEnabled) {
      await updateJob(jobId, {
        stage: "transcribe", progress: 72,
        message: "Transcribing audio with faster-whisper (word timestamps, cached)…",
      });
      const { sha256File } = await import("./ffmpeg");
      const sha = await sha256File(video.path).catch(() => "");
      transcript = await getTranscript(video.path, sha || videoId, 0, 0);
      await updateJob(jobId, {
        stage: "transcribe", progress: 73,
        message: transcript
          ? `Transcript ready: ${transcript.words.length} words, language=${transcript.language}`
          : "Transcription unavailable (model not ready) — cutting without captions.",
        stagesLogAppend: { stage: "transcribe", progress: 73, message: transcript ? `whisper: ${transcript.words.length} words (${transcript.language})` : "whisper unavailable", ts: new Date().toISOString() },
      });
    }
    await db.clip.deleteMany({ where: { videoId } });
    let done = 0;
    for (const c of chosen) {
      assertNotKilled(killGen);
      // 🎬 sentence-boundary fitting: never start a Short mid-sentence
      let startSec = c.start;
      if (transcript && transcript.words.length > 3) {
        startSec = snapStartToSentence(transcript.words, c.start, Math.max(0, c.start - 8));
      }
      const clipId = `${videoId}_${startSec.toFixed(0)}s`;
      const clipPath = `${CLIPS_DIR}/${clipId}.mp4`;
      const thumbPath = `${THUMBS_DIR}/${clipId}.jpg`;
      try {
        // 🎬 word-synced captions from the cached transcript
        const assPath = transcript && transcript.words.length > 3
          ? writeClipAss(transcript, startSec, c.end, clipId)
          : null;
        // Shorts guarantee: ALWAYS vertical 9:16 regardless of settings
        // (width > height would make YouTube classify the clip as a regular video)
        await cutVerticalClip({
          srcPath: video.path,
          startSec,
          endSec: c.end,
          outPath: clipPath,
          watermarkText: settings.watermarkText,
          outputWidth: Math.min(settings.outputWidth, settings.outputHeight),
          outputHeight: Math.max(settings.outputWidth, settings.outputHeight),
          quality: settings.quality,
          subtitlesPath: assPath,
          framing: settings.verticalFraming === "blur" ? "blur" : "crop",
        });
        await extractThumbnail(clipPath, thumbPath);
        await db.clip.create({
          data: {
            videoId, startSec, endSec: c.end,
            path: clipPath, thumbPath, score: c.final, status: "pending",
          },
        });
      } catch (err) {
        await updateJob(jobId, {
          stage: "cut", progress: 75 + Math.round((done / chosen.length) * 10),
          message: `Clip at ${c.start}s failed: ${(err as Error).message}`,
          stagesLogAppend: { stage: "cut", progress: 0, message: `Clip ${c.start}s failed: ${(err as Error).message}`, ts: new Date().toISOString() },
        });
      }
      done++;
      const pct = 75 + Math.round((done / chosen.length) * 12);
      await updateJob(jobId, { stage: "cut", progress: pct, message: `Rendered vertical clip ${done}/${chosen.length}` });
    }

    // ── METADATA GENERATION ────────────────────────────────────────────
    await updateJob(jobId, {
      stage: "metadata", progress: 90,
      message: settings.aiEnabled ? `Generating titles/hashtags with GLM (${settings.glmTextModel})…` : "Applying default metadata (AI disabled)…",
    });
    const clips = await db.clip.findMany({ where: { videoId } });
    for (const clip of clips) {
      assertNotKilled(killGen);
      const cand = await db.candidate.findFirst({ where: { videoId, startSec: clip.startSec } });
      const context =
        `Clip from GTA 6 gameplay video "${video.filename}", ${Math.round(clip.endSec - clip.startSec)}s long, ` +
        `starting at ${Math.round(clip.startSec)}s. Detection score ${Math.round(clip.score)}/100. ` +
        (cand?.glmReason ? `Vision model noted: ${cand.glmReason}.` : "Heuristic detection only (no vision notes).");
      const meta = await generateMetadata(context, settings);
      const final = meta ?? FALLBACK_METADATA;
      await db.clip.update({
        where: { id: clip.id },
        data: { title: final.title, description: final.description, hashtags: JSON.stringify(final.hashtags) },
      });
    }

    // ── AUTO-PUBLISH (optional) ────────────────────────────────────────
    if (settings.ytAutoPublish && ytConnected(settings) && clips.length > 0) {
      await updateJob(jobId, {
        status: "running", stage: "publish", progress: 95,
        message: "Auto-publish enabled — uploading approved Shorts to your YouTube channel…",
        stagesLogAppend: { stage: "publish", progress: 95, message: "Auto-publish to YouTube started", ts: new Date().toISOString() },
      });
      for (const clip of clips) {
        try {
          // TCSE: if the clip lives only in Telegram storage, restore+verify it first
          const { path: clipFilePath } = await ensureClipFileForPublish("main", clip.id);
          let tags: string[] = [];
          try { tags = JSON.parse(clip.hashtags || "[]"); } catch { /* ignore */ }
          if (!tags.includes("#Shorts")) tags.push("#Shorts");
          const { youtubeId } = await publishShort(settings, {
            filePath: clipFilePath,
            title: clip.title || "GTA 6 VIBES Short",
            description: `${clip.description || clip.title}\n\n${tags.join(" ")}`,
            tags: tags.map((t) => t.replace(/^#/, "")),
            privacy: settings.ytPrivacy,
          });
          await db.clip.update({ where: { id: clip.id }, data: { youtubeId, publishedAt: new Date() } });
          await afterPublishCleanup("main", clip.id);
          await updateJob(jobId, {
            stagesLogAppend: { stage: "publish", progress: 95, message: `Published Short https://youtube.com/shorts/${youtubeId}`, ts: new Date().toISOString() },
          });
        } catch (pubErr) {
          await updateJob(jobId, {
            stagesLogAppend: { stage: "publish", progress: 95, message: `Publish failed for clip ${clip.id}: ${(pubErr as Error).message}`, ts: new Date().toISOString() },
          });
        }
      }
    }

    // ── External storage (Filebase): keep the source safe off-disk ──────
    if (settings.storageUploadEnabled && (await storageConfigured()) && !(video.storageKey && video.storageStatus === "uploaded")) {
      await updateJob(jobId, {
        stage: "upload", progress: 97,
        message: "Uploading source video to external storage (multipart, Filebase)…",
        stagesLogAppend: { stage: "upload", progress: 97, message: "External storage upload queued", ts: new Date().toISOString() },
      });
      queueStorageUpload(videoId, settings.storageDeleteLocalAfterUpload);
    }

    // ── 📦 Telegram Cloud Storage (optional, ON-DEMAND): move clips off-disk ──
    // Strict no-op unless the user enabled the feature in the dashboard.
    if (settings.tgStorageEnabled) {
      const freshClips = await db.clip.findMany({ where: { videoId } });
      await updateJob(jobId, {
        stage: "tg-upload", progress: 97,
        message: `Telegram Cloud Storage enabled — queuing ${freshClips.length} clips for chunked upload…`,
        stagesLogAppend: { stage: "tg-upload", progress: 97, message: "TCSE chunked uploads queued", ts: new Date().toISOString() },
      });
      for (const clip of freshClips) queueTcseUpload("main", clip.id);
    }

    // ── TMP CLEANUP: remove temp dirs older than the configured window ──
    try {
      const maxAgeMs = Math.max(1, settings.cleanupTmpHours) * 3600_000;
      const now = Date.now();
      for (const entry of fs.readdirSync(TMP_DIR, { withFileTypes: true })) {
        const full = `${TMP_DIR}/${entry.name}`;
        try {
          if (now - fs.statSync(full).mtimeMs > maxAgeMs) fs.rmSync(full, { recursive: true, force: true });
        } catch { /* racing cleanup is fine */ }
      }
    } catch { /* tmp dir may not exist yet */ }

    // ── DONE ───────────────────────────────────────────────────────────
    await db.video.update({ where: { id: videoId }, data: { status: "analyzed" } });
    await updateJob(jobId, {
      status: "completed", stage: "done", progress: 100,
      message: `Completed: ${clips.length} Shorts awaiting your approval in Shorts Studio.`,
      stagesLogAppend: { stage: "done", progress: 100, message: "Pipeline completed", ts: new Date().toISOString() },
    });
  } catch (err) {
    const message = (err as Error).message ?? "Unknown pipeline error";
    await db.video.update({ where: { id: videoId }, data: { status: "failed" } }).catch(() => undefined);
    await updateJob(jobId, {
      status: "failed", stage: "error", error: message, message: `Pipeline failed: ${message}`,
      stagesLogAppend: { stage: "error", progress: 0, message, ts: new Date().toISOString() },
    }).catch(() => undefined);
  } finally {
    globalForQueue.__gtaQueue = null;
  }
}

export function startPipeline(videoId: string, jobId: string): void {
  void runPipeline(videoId, jobId).catch((err) => {
    console.error("[pipeline] unhandled:", err);
    globalForQueue.__gtaQueue = null;
  });
}

export function pipelineBusy(): boolean {
  return isBusy();
}
