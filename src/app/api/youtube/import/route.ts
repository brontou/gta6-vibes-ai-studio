import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { parseYouTubeUrl, probeWithYtDlp, downloadYouTubeVideo, type DownloadProgress } from "@/lib/youtube";
import { parseKickUrl, probeKick, recordKickLive } from "@/lib/kick";
import { probeVideo, sha256File, ensureStorageDirs, UPLOADS_DIR, TMP_DIR } from "@/lib/ffmpeg";
import { startPipeline, runPipeline, pipelineBusy } from "@/lib/pipeline";
import fs from "fs";
import path from "path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const globalForDl = globalThis as unknown as { __gtaDownload?: string | null };

function downloadBusy(): boolean {
  return !!globalForDl.__gtaDownload;
}

async function updateJob(jobId: string, patch: Partial<{ stage: string; progress: number; message: string; status: string; error: string | null; logLine: string }>) {
  const data: Record<string, unknown> = { ...patch };
  const logLine = data.logLine;
  delete data.logLine;
  if (logLine) {
    const job = await db.job.findUnique({ where: { id: jobId } });
    const log: string[] = job ? JSON.parse(job.stagesLog) : [];
    log.push(String(logLine));
    data.stagesLog = JSON.stringify(log.slice(-200));
  }
  await db.job.update({ where: { id: jobId }, data }).catch(() => undefined);
  // 🖥️ mirror into the server terminal feed
  try {
    const { termLog } = await import("@/lib/term");
    if (patch.message) termLog(patch.stage || "yt", patch.message, patch.status === "failed" ? "err" : patch.status === "completed" ? "ok" : "info");
    else if (logLine) termLog(patch.stage || "yt", String(logLine), "info");
  } catch { /* optional */ }
}

/**
 * Import a YouTube video into the studio and automatically run the
 * existing highlight pipeline afterwards.
 *
 * - Streams to disk in chunks (yt-dlp .part files) — never full-video-in-RAM.
 * - Interrupted downloads resume (.part continuation) on retry.
 * - Refuses private/premium/members-only/currently-live sources.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { url?: string; liveMinutes?: number; liveParts?: number; maxMinutes?: number; startMinutes?: number; romance?: boolean; tips?: boolean; wild?: boolean };
  const { url, romance, tips, wild, startMinutes } = body;
  if (!url) return NextResponse.json({ error: "No URL provided" }, { status: 400 });

  // ── Resolve source: YouTube first, then Kick (VOD / clip / live), then Twitch VODs ──
  const yt = parseYouTubeUrl(url);
  const kick = yt ? null : parseKickUrl(url);
  const { parseTwitchUrl } = await import("@/lib/twitch");
  const twitch = !yt && !kick ? parseTwitchUrl(url) : null;
  if (!yt && !kick && !twitch) {
    return NextResponse.json({ error: "ماشي رابط صحيح — YouTube ولا Kick (VOD/clip/live) ولا Twitch VOD" }, { status: 400 });
  }

  if (kick && kick.kind === "live") {
    // ── LIVE RECORDING path: record from now, in N sequential parts of the
    //    same length, then remux each part and hand it to the pipeline.
    if (downloadBusy() || pipelineBusy()) {
      return NextResponse.json({ error: "Importer busy — one download/processing job is already running" }, { status: 409 });
    }
    ensureStorageDirs();
    const liveMinutes = Math.max(1, Math.min(120, body.liveMinutes ?? 15));
    const liveParts = Math.max(1, Math.min(8, body.liveParts ?? 1));
    const totalMinutes = liveMinutes * liveParts;

    // Pipelines are heavy (ffmpeg re-encode) — chain them so parts never run
    // two pipelines at once, while the next recording proceeds in parallel.
    let pipelineChain: Promise<unknown> = Promise.resolve();
    const queuePipeline = async (videoId: string) => {
      const pipelineJob = await db.job.create({
        data: { videoId, kind: "pipeline", status: "queued", stage: "queued", message: "Queued after Kick live recording" },
      });
      pipelineChain = pipelineChain.then(async () => {
        if (romance) {
          const { runRomancePipeline } = await import("@/lib/romance");
          return runRomancePipeline(videoId, pipelineJob.id);
        }
        return runPipeline(videoId, pipelineJob.id);
      }).catch(async (err) => {
        console.error("[pipeline] part failed:", err);
        await db.video.update({ where: { id: videoId }, data: { status: "failed" } }).catch(() => undefined);
        await updateJob(pipelineJob.id, { status: "failed", stage: "error", error: String((err as Error).message ?? err), message: "Pipeline failed" }).catch(() => undefined);
      });
    };

    const partLabel = (part: number) => (liveParts > 1 ? `الجزء ${part}/${liveParts}` : "البث");

    const createPartRows = async (part: number) => {
      const tmpLiveDir = path.join(TMP_DIR, "youtube", `kick_live_${kick.channel}_${Date.now()}_p${part}`);
      fs.mkdirSync(tmpLiveDir, { recursive: true });
      const video = await db.video.create({
        data: {
          filename: liveParts > 1 ? `kick_live_${kick.channel}_part${part}.mp4` : `kick_live_${kick.channel}.mp4`,
          path: "",
          sha256: `src_kick_live_${kick.channel}_${Date.now()}_p${part}`,
          sourceUrl: kick.normalizedUrl,
          durationSec: 0,
          status: "downloading",
        },
      });
      const job = await db.job.create({
        data: {
          videoId: video.id, kind: "youtube_download", status: "running", stage: "record",
          message: liveParts > 1
            ? `تسجيل ${partLabel(part)} — ${liveMinutes} دقايق… (المجموع ${totalMinutes} دق)`
            : `Starting live recording of ${liveMinutes} minutes…`,
        },
      });
      return { video, job, tmpLiveDir };
    };

    const recordAndFinalizePart = async (
      part: number,
      rows: { video: { id: string }; job: { id: string }; tmpLiveDir: string }
    ) => {
      const result = await recordKickLive({
        url: kick!.normalizedUrl,
        outDir: rows.tmpLiveDir,
        maxMinutes: liveMinutes,
        onProgress: (mb) => {
          void updateJob(rows.job.id, {
            stage: "record",
            message: liveParts > 1
              ? `كنسجل ${partLabel(part)}… ${Math.round(mb)} MB على القرص`
              : `كنسجل البث الحي… ${Math.round(mb)} MB على القرص`,
          });
        },
        onLog: (line) => {
          if (/recording|deadline|ERROR|Writing|Destination/i.test(line)) {
            void updateJob(rows.job.id, { logLine: line.slice(0, 300) });
          }
        },
      });
      await updateJob(rows.job.id, { stage: "finalize", progress: 75, message: "التسجيل كمل — كنحولو للستوديو…" });
      const partSuffix = liveParts > 1 ? `_part${part}` : "";
      const finalName = `kick_live_${kick!.channel}_${Date.now()}${partSuffix}.mp4`;
      const finalPath = path.join(UPLOADS_DIR, finalName);
      fs.renameSync(result.filePath, finalPath);
      const sha256 = await sha256File(finalPath);
      const media = await probeVideo(finalPath);
      await db.video.update({
        where: { id: rows.video.id },
        data: {
          filename: finalName,
          path: finalPath,
          sha256,
          durationSec: media.durationSec,
          width: media.width,
          height: media.height,
          fps: media.fps,
          sizeMb: Math.round((fs.statSync(finalPath).size / 1024 / 1024) * 10) / 10,
          status: "imported",
        },
      });
      await updateJob(rows.job.id, {
        status: "completed", stage: "handoff", progress: 72,
        message: liveParts > 1
          ? `${partLabel(part)} تسجل وكمل — pipeline ديال AI فالطابور…`
          : "تسجيل البث كمل — pipeline ديال AI بدات…",
      });
      void queuePipeline(rows.video.id);
    };

    // Part 1 rows are created synchronously so the UI gets a job id to poll.
    const first = await createPartRows(1);
    globalForDl.__gtaDownload = first.job.id;
    void (async () => {
      try {
        await recordAndFinalizePart(1, first);
        for (let part = 2; part <= liveParts; part++) {
          const rows = await createPartRows(part);
          try {
            await recordAndFinalizePart(part, rows);
          } catch (err) {
            // Stream likely ended or got blocked — mark and stop remaining parts.
            await db.video.update({ where: { id: rows.video.id }, data: { status: "failed" } }).catch(() => undefined);
            await updateJob(rows.job.id, { status: "failed", stage: "error", error: (err as Error).message, message: `فشل التسجيل (${partLabel(part)}): ${(err as Error).message}` });
            break;
          }
        }
      } catch (err) {
        await db.video.update({ where: { id: first.video.id }, data: { status: "failed" } }).catch(() => undefined);
        await updateJob(first.job.id, { status: "failed", stage: "error", error: (err as Error).message, message: `فشل التسجيل: ${(err as Error).message}` });
      } finally {
        // wait for the queued pipelines so the busy flag matches reality
        await pipelineChain.catch(() => undefined);
        globalForDl.__gtaDownload = null;
      }
    })();
    return NextResponse.json(
      { videoId: first.video.id, jobId: first.job.id, parts: liveParts, minutesPerPart: liveMinutes, totalMinutes },
      { status: 202 }
    );
  }

  const sourceId = yt ? yt.videoId : twitch ? `twitch_${twitch.id}` : `kick_${kick!.id}`;
  const normalizedUrl = yt ? yt.normalizedUrl : twitch ? twitch.normalizedUrl : kick!.normalizedUrl;

  const probe = yt
    ? await probeWithYtDlp(yt.normalizedUrl, process.env.YOUTUBE_COOKIES_FILE ?? null)
    : twitch
      ? await probeWithYtDlp(twitch.normalizedUrl, null)
      : await (async () => {
        const k = await probeKick(kick!.normalizedUrl, kick!);
        return { available: k.ok && !k.isLive, extractionUnavailable: false, reason: k.reason, duration: k.durationSec };
      })();
  if (!probe.available && !(probe as { extractionUnavailable?: boolean }).extractionUnavailable) {
    return NextResponse.json({ error: probe.reason ?? "This source cannot be imported" }, { status: 400 });
  }

  // Duplicate detection by source URL — but interrupted/failed attempts are
  // resumed instead of rejected (interrupted-job recovery).
  const existing = await db.video.findFirst({ where: { sourceUrl: normalizedUrl } });
  if (existing && !["downloading", "failed"].includes(existing.status)) {
    return NextResponse.json(
      { error: "هاد الفيديو راه مستورد من قبل", existingId: existing.id },
      { status: 409 }
    );
  }
  if (downloadBusy() || pipelineBusy()) {
    return NextResponse.json({ error: "Importer busy — one download/processing job is already running" }, { status: 409 });
  }

  ensureStorageDirs();
  const cookiesFile = process.env.YOUTUBE_COOKIES_FILE ?? null;
  const tmpDir = path.join(TMP_DIR, "youtube", sourceId);
  fs.mkdirSync(tmpDir, { recursive: true });

  const provisionalHash = `src_${sourceId}`;
  // If a previous attempt left a failed row for this URL, reuse/resume it.
  const previousAttempt = await db.video.findFirst({ where: { sha256: provisionalHash } });
  const video = previousAttempt ?? (await db.video.create({
    data: {
      filename: `${yt ? "youtube" : "kick"}_${sourceId.replace(/^kick_/, "")}.mp4`,
      path: "", // set after download completes
      sha256: provisionalHash,
      sourceUrl: normalizedUrl,
      durationSec: probe.duration ?? 0,
      status: "downloading",
    },
  }));
  // Mark stale running download jobs from an interrupted session.
  await db.job.updateMany({
    where: { videoId: video.id, kind: "youtube_download", status: "running" },
    data: { status: "interrupted" },
  });
  await db.video.update({ where: { id: video.id }, data: { status: "downloading" } });

  const job = await db.job.create({
    data: { videoId: video.id, kind: "youtube_download", status: "running", stage: "download", message: "Starting YouTube download…" },
  });

  globalForDl.__gtaDownload = job.id;
  void (async () => {
    const lastPct = new Map<string, number>();
    const throttled = (key: string, pct: number): boolean => {
      const prev = lastPct.get(key) ?? -1;
      if (pct - prev >= 1 || pct >= 100) { lastPct.set(key, pct); return true; }
      return false;
    };
    try {
      const result = await downloadYouTubeVideo({
        url: normalizedUrl,
        outDir: tmpDir,
        cookiesFile,
        maxMinutes: body.maxMinutes && body.maxMinutes > 0 ? body.maxMinutes : undefined,
        startMinutes: body.startMinutes && body.startMinutes > 0 ? Math.floor(body.startMinutes) : undefined,
        onProgress: (p: DownloadProgress, raw: string) => {
          if (throttled("dl", p.percent)) {
            void updateJob(job.id, {
              stage: "download",
              progress: Math.max(2, Math.min(70, Math.round(p.percent * 0.7))),
              message: `Downloading: ${p.percent.toFixed(1)}% · ${p.downloadedMb} MB${p.speedMb ? ` · ${p.speedMb}` : ""}${p.eta ? ` · ETA ${p.eta}` : ""}`,
              logLine: raw,
            });
          }
        },
        onLog: (line) => {
          if (/\[Merger\]|\[ExtractAudio\]|Resuming|fragment|ERROR|WARNING .*[Dd]RM/i.test(line)) {
            void updateJob(job.id, { logLine: line.slice(0, 300) });
          }
        },
      });

      // Move finished file into the uploads workspace
      await updateJob(job.id, { stage: "finalize", progress: 75, message: "Download complete — moving into processing workspace…" });
      const finalName = `${yt ? "youtube" : twitch ? "twitch" : "kick"}_${sourceId.replace(/^(kick_|twitch_)/, "")}.mp4`;
      const finalPath = path.join(UPLOADS_DIR, finalName);
      fs.renameSync(result.filePath, finalPath);

      // Real content hash + duplicate check
      const sha256 = await sha256File(finalPath);
      const dup = await db.video.findFirst({ where: { sha256, id: { not: video.id } } });
      if (dup) {
        fs.unlinkSync(finalPath);
        await db.video.update({ where: { id: video.id }, data: { status: "failed" } });
        await updateJob(job.id, { status: "failed", stage: "error", error: "Duplicate: a video with identical content already exists in the studio", progress: 0 });
        return;
      }

      const media = await probeVideo(finalPath);
      await db.video.update({
        where: { id: video.id },
        data: {
          filename: finalName,
          path: finalPath,
          sha256,
          durationSec: media.durationSec,
          width: media.width,
          height: media.height,
          fps: media.fps,
          sizeMb: Math.round((fs.statSync(finalPath).size / 1024 / 1024) * 10) / 10,
          status: "imported",
        },
      });
      await updateJob(job.id, {
        status: "completed", stage: "handoff", progress: 72,
        message: "Import complete — handing off to the AI Shorts pipeline…",
      });

      // ── AUTO-RUN the existing pipeline (chunk → scenes → frames → GLM → Shorts)
      // GTA VI ROMANCE: when romance=true the ISOLATED romance pipeline runs
      // instead — its own GLM prompts, its own clips table and its OWN channel.
      const pipelineJob = await db.job.create({
        data: { videoId: video.id, kind: romance ? "romance" : tips ? "tips" : wild ? "wild" : "pipeline", status: "running", stage: "queued", message: romance ? "💗 Romance auto-start" : tips ? "🔧 TIPS auto-start" : wild ? "💥 WILD auto-start" : "Auto-started after YouTube import" },
      });
      if (romance) {
        const { startRomance } = await import("@/lib/romance");
        startRomance(video.id, pipelineJob.id);
      } else if (tips) {
        const { startTips } = await import("@/lib/tips");
        startTips(video.id, pipelineJob.id);
      } else if (wild) {
        const { startWild } = await import("@/lib/wild");
        startWild(video.id, pipelineJob.id);
      } else {
        startPipeline(video.id, pipelineJob.id);
      }
    } catch (err) {
      const raw = (err as Error).message ?? "Download failed";
      const botCheck = /Sign in to confirm|not a bot/i.test(raw);
      const message = botCheck
        ? "YouTube blocked the download from this server IP (\"Sign in to confirm you're not a bot\"). This is standard for cloud IPs. Fixes: (1) set YOUTUBE_COOKIES_FILE in .env to cookies exported from your own logged-in browser — only for content you own or are licensed to reuse, or (2) download the file locally and use Import Videos → Upload instead."
        : raw;
      await db.video.update({ where: { id: video.id }, data: { status: "failed" } }).catch(() => undefined);
      await updateJob(job.id, { status: "failed", stage: "error", error: message, message: `Download failed: ${message}` });
    } finally {
      globalForDl.__gtaDownload = null;
      // keep tmp dir for resume; a periodic cleanup trims it
    }
  })();

  return NextResponse.json({ videoId: video.id, jobId: job.id }, { status: 202 });
}

/** Interrupted-job recovery: list videos stuck in "downloading" so the UI can offer a retry. */
export async function GET() {
  const stuck = await db.video.findMany({ where: { status: "downloading" } });
  return NextResponse.json({ stuck });
}
