/**
 * 🎯 AUTO-HUNTER (القنّاص الذكي) — fully autonomous pipeline:
 *
 *   search (high-view GTA 6 streams/VODs) → import first N minutes →
 *   existing AI pipeline → boost with audience targeting → approve →
 *   publish (or schedule at golden slots) — hands-free, on a timer.
 *
 * Discovery uses yt-dlp `ytsearch` flat listings (views + duration without
 * any API key) — same philosophy as api-anything / Agent-Reach ("give the
 * agent a read-API for the web"), but wired natively for reliability.
 *
 * Download/import/publish reuse the battle-tested routes:
 *   POST /api/youtube/import      (dedupe + yt-dlp + auto pipeline, now
 *                                  with maxMinutes partial grab)
 *   POST /api/clips/[id]/publish  (duplicate guard + audience-aware meta)
 * The background loop lives in ensureHunterLoop() (instrumentation.ts)
 * and ticks every 60s: start a cycle when due, finalize finished pipelines.
 */

import { db } from "@/lib/db";
import { getSettings, type StudioSettings } from "@/lib/settings";
import { execFile } from "child_process";
import { promisify } from "util";
import { AUDIENCE_PACKS, applyAudience, bestSlotForPack, isAudienceKey, type AudienceKey } from "@/lib/boost";
import { pipelineBusy, startPipeline } from "@/lib/pipeline";
import { ytConnected } from "@/lib/youtubePublish";

const exec = promisify(execFile);

/** Internal base URL — the hunter calls its own studio routes. */
const BASE = process.env.HUNTER_BASE_URL ?? "http://localhost:3000";

type G = { __gtaHunter?: { loopStarted?: boolean; ticking?: boolean } };
const g = globalThis as unknown as G;

/* ─────────────────────────── yt-dlp helpers ─────────────────────────── */

async function ytDlpVersion(): Promise<string | null> {
  try {
    const { stdout } = await exec("python3", ["-m", "yt_dlp", "--version"], { timeout: 20_000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

/** Sandbox resets drop pip packages — auto-reinstall yt-dlp if missing. */
export async function ensureYtDlp(): Promise<string | null> {
  let v = await ytDlpVersion();
  if (!v) {
    try {
      await exec("pip3", ["install", "-q", "yt-dlp"], { timeout: 180_000 });
      v = await ytDlpVersion();
    } catch { /* still missing */ }
  }
  return v;
}

/* ───────────────────────────── search ──────────────────────────────── */

export type HuntCandidate = {
  id: string; url: string; title: string; channel: string;
  views: number; durationSec: number; source: "youtube" | "kick";
};

export type SearchResult = {
  candidates: HuntCandidate[]; // ranked by views, deduped against the DB
  considered: number;          // total found before filters
  ytDlp: string | null;
};

/** Search YouTube (no API key) and rank sources by view count.
 *  YouTube gives the TRENDING SIGNAL (views per keyword). Actual downloads
 *  from cloud IPs are usually blocked by the bot-check, so the list also
 *  includes fresh Kick VODs from the followed channels as a fallback —
 *  Kick downloads work reliably from this environment. */
export async function searchCandidates(settings: StudioSettings): Promise<SearchResult> {
  const ytDlp = await ensureYtDlp();
  if (!ytDlp) throw new Error("yt-dlp ماشي موجود وتثبيت الفوري فشل — جرب مرة أخرى");

  const keywords = settings.hunterKeywords.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 5);
  const seen = new Set<string>();
  const yt: HuntCandidate[] = [];

  for (const kw of keywords) {
    try {
      const { stdout } = await exec(
        "python3",
        [
          "-m", "yt_dlp", "--flat-playlist", "--no-warnings", "--quiet",
          "--print", "%(view_count)s\t%(duration)s\t%(id)s\t%(channel)s\t%(title)s",
          `ytsearch30:${kw}`,
        ],
        { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 }
      );
      for (const line of stdout.split("\n")) {
        const [viewsRaw, durRaw, id, channel, ...titleParts] = line.split("\t");
        if (!id || seen.has(id)) continue;
        const views = Number(viewsRaw);
        const durationSec = Number(durRaw);
        const title = (titleParts.join("\t") || "").trim();
        if (!Number.isFinite(views) || !Number.isFinite(durationSec)) continue; // live/NA rows
        seen.add(id);
        yt.push({ id, url: `https://www.youtube.com/watch?v=${id}`, title, channel: channel ?? "", views, durationSec, source: "youtube" });
      }
    } catch (e) {
      console.error(`[hunter] search "${kw}" failed:`, (e as Error).message);
    }
  }

  // view + duration filters (must be long enough for a 10-min grab,
  // short enough to not be an endless re-upload)
  const ytFiltered = yt.filter(
    (c) => c.views >= settings.hunterMinViews && c.durationSec >= 480 && c.durationSec <= 6 * 3600
  );
  ytFiltered.sort((a, b) => b.views - a.views);

  // ── Kick fallback: newest/longest VODs from followed channels ──
  const kick: HuntCandidate[] = [];
  const channels = settings.hunterKickChannels.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 6);
  for (const ch of channels) {
    try {
      const { stdout } = await exec(
        "python3",
        [
          "-m", "yt_dlp", "--flat-playlist", "--no-warnings", "--quiet",
          "--print", "%(duration)s\t%(id)s\t%(title)s",
          `https://kick.com/${ch}/videos`,
        ],
        { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }
      );
      for (const line of stdout.split("\n")) {
        const [durRaw, id, ...titleParts] = line.split("\t");
        if (!id || seen.has(id)) continue;
        const durationSec = Number(durRaw);
        if (!Number.isFinite(durationSec) || durationSec < 480) continue;
        seen.add(id);
        kick.push({
          id, url: `https://kick.com/${ch}/videos/${id}`,
          title: (titleParts.join("\t") || "").trim(), channel: ch,
          views: 0, durationSec, source: "kick",
        });
      }
    } catch (e) {
      console.error(`[hunter] kick "${ch}" failed:`, (e as Error).message);
    }
  }
  kick.sort((a, b) => b.durationSec - a.durationSec); // longest first = most material

  // dedupe:
  //  - Kick VODs: only exclude what was SUCCESSFULLY imported (a failed
  //    download attempt must NOT blacklist the VOD forever — that is what
  //    exhausted the list and made the hunter bring nothing).
  //  - YouTube: exclude imported + previously attempted (downloads are
  //    expensive and usually bot-blocked from this IP — don't loop on them).
  const imported = new Set<string>();
  const attempted = new Set<string>();
  const [vids, runs] = await Promise.all([
    db.video.findMany({ select: { sourceUrl: true } }),
    db.huntRun.findMany({ select: { sourceUrl: true } }),
  ]);
  const extractId = (s: string): string | null => {
    const m = /(?:v=|\/shorts\/|youtu\.be\/|\/videos\/|\/live\/|\/video\/)([\w-]{6,})/.exec(s);
    return m ? m[1] : null;
  };
  for (const s of vids.map((v) => v.sourceUrl ?? "")) {
    const id = extractId(s);
    if (id) { imported.add(id); attempted.add(id); }
  }
  for (const s of runs.map((r) => r.sourceUrl)) {
    const id = extractId(s);
    if (id) attempted.add(id);
  }
  const blocked = await db.setting.findUnique({ where: { key: "hunterYoutubeBlocked" } }).catch(() => null);
  const ytRanked = ytFiltered.filter((c) => !attempted.has(c.id));
  const kickRanked = kick.filter((c) => !imported.has(c.id));
  // Once YouTube bot-check blocks us, Kick sources go first for this session.
  const candidates = blocked ? [...kickRanked, ...ytRanked] : [...ytRanked, ...kickRanked];
  return {
    candidates,
    considered: yt.length + kick.length,
    ytDlp,
  };
}

/* ─────────────────────────── run bookkeeping ────────────────────────── */

async function logRun(runId: string, msg: string): Promise<void> {
  const { termLog } = await import("@/lib/term");
  termLog("hunt", msg, /❌|فشل|failed/i.test(msg) ? "err" : /✅|كمل|completed/i.test(msg) ? "ok" : "info");
  const run = await db.huntRun.findUnique({ where: { id: runId } }).catch(() => null);
  const log: { ts: string; msg: string }[] = run ? JSON.parse(run.log || "[]") : [];
  log.push({ ts: new Date().toISOString(), msg });
  await db.huntRun.update({
    where: { id: runId },
    data: {
      log: JSON.stringify(log.slice(-60)),
      updatedAt: new Date(),
    },
  }).catch(() => undefined);
}

async function failRun(runId: string, message: string): Promise<void> {
  await logRun(runId, `❌ ${message}`);
  await db.huntRun.update({ where: { id: runId }, data: { status: "failed", message } }).catch(() => undefined);
  // Download/pipeline failures → allow immediate retry cycles for the next
  // 45 min (dedupe skips already-tried sources); "no candidates" → clear it.
  if (message.includes("ماكاينش مرشح")) {
    await db.setting.deleteMany({ where: { key: "hunterRetryUntil" } }).catch(() => undefined);
  } else {
    const until = new Date(Date.now() + 10 * 60_000).toISOString();
    await db.setting.upsert({
      where: { key: "hunterRetryUntil" },
      update: { value: until },
      create: { key: "hunterRetryUntil", value: until },
    }).catch(() => undefined);
  }
}

async function retryWindowActive(): Promise<boolean> {
  const row = await db.setting.findUnique({ where: { key: "hunterRetryUntil" } }).catch(() => null);
  return Boolean(row && new Date(row.value).getTime() > Date.now());
}

/* ─────────────────────────── hunt cycle ─────────────────────────────── */

/** One full cycle: search → import (download+pipeline auto-start). */
export async function runHuntCycle(settings: StudioSettings): Promise<ReturnType<typeof db.huntRun.findUnique>> {
  const run = await db.huntRun.create({
    data: { status: "running", stage: "search", message: "كنقلب على أحسن فيديو GTA 6…" },
  });
  try {
    const { candidates, considered } = await searchCandidates(settings);
    await logRun(run.id, `فحصت ${considered} نتيجة — ${candidates.length} مرشح جديد فوق ${settings.hunterMinViews.toLocaleString()} مشاهدة`);

    if (candidates.length === 0) {
      await failRun(run.id, "ماكاينش مرشح جديد كايجاوز الحد ديال المشاهدات — نجرب من بعد");
      return db.huntRun.findUnique({ where: { id: run.id } });
    }

    for (const cand of candidates.slice(0, 6)) {
      await db.huntRun.update({
        where: { id: run.id },
        data: {
          stage: "download", sourceUrl: cand.url, title: cand.title.slice(0, 180),
          channel: cand.channel.slice(0, 120), views: Math.min(cand.views, 2_000_000_000),
          durationSec: cand.durationSec,
          message: `كنحمل أول ${settings.hunterDownloadMinutes} دقايق من: ${cand.title.slice(0, 70)}`,
        },
      });
      const viewsLabel = cand.source === "kick" ? "Kick" : `${(cand.views / 1000).toFixed(0)}K مشاهدة`;
      await logRun(run.id, `محاولة تحميل (${cand.source === "kick" ? "⚡ Kick" : "▶ YouTube"}): ${cand.title.slice(0, 80)} · ${viewsLabel} · ${cand.channel}`);

      const r = await fetch(`${BASE}/api/youtube/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: cand.url, maxMinutes: settings.hunterDownloadMinutes }),
      }).catch((e) => null);
      if (r && r.ok) {
        const d = (await r.json().catch(() => ({}))) as { videoId?: string };
        await logRun(run.id, "الاستيراد بدى ✅ — التحميل ثم pipeline ديال AI أوتوماتيك");
        await db.huntRun.update({
          where: { id: run.id },
          data: {
            status: "processing", stage: "pipeline", videoId: d.videoId ?? null,
            message: "كنتسناو المعالجة… Shorts غادي يتولدو وينشرو بوحدهم",
          },
        });
        return db.huntRun.findUnique({ where: { id: run.id } });
      }
      const err = r ? (await r.json().catch(() => ({}))) : {};
      const errMsg = String(err.error ?? "");
      if (/Sign in to confirm|not a bot/i.test(errMsg)) {
        // Cloud-IP bot-check — remember it so future cycles try Kick first.
        await db.setting.upsert({
          where: { key: "hunterYoutubeBlocked" },
          update: { value: new Date().toISOString() },
          create: { key: "hunterYoutubeBlocked", value: new Date().toISOString() },
        }).catch(() => undefined);
        await logRun(run.id, "يوتوب كيبلوكي التحميل من هاد الـ IP (bot-check) — Kick غادي يولي فالمقدمة");
      }
      await logRun(run.id, `فشل استيراد ${cand.id}: ${errMsg || "network error"} — نجرب المرشح لي موراه`);
    }
    await failRun(run.id, "كل المرشحين فشل الاستيراد ديالهم");
  } catch (e) {
    await failRun(run.id, (e as Error).message);
  }
  return db.huntRun.findUnique({ where: { id: run.id } });
}

/* ─────────────────────────── finalize ───────────────────────────────── */

function pickAudience(mode: string, clipId: string): AudienceKey {
  if (mode === "international") return "international";
  if (mode === "mixed") {
    let h = 0;
    for (const ch of clipId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return h % 2 === 0 ? "arabic" : "international";
  }
  return "arabic";
}

/** Next occurrence of a golden hour (Africa/Casablanca), plus stagger hours. */
function nextSlotDate(hourLocal: number, staggerHours = 0): Date {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now); // YYYY-MM-DD
  let when = new Date(`${parts}T${String(hourLocal).padStart(2, "0")}:00:00+01:00`);
  if (when.getTime() <= now.getTime()) when = new Date(when.getTime() + 24 * 3600_000);
  return new Date(when.getTime() + staggerHours * 3600_000);
}

/** Pipeline finished → pick top shorts, target, approve, publish/schedule. */
async function finalizeHunt(runId: string, settings: StudioSettings): Promise<void> {
  const run = await db.huntRun.findUnique({ where: { id: runId } });
  if (!run?.videoId) return;
  const video = await db.video.findUnique({ where: { id: run.videoId } });
  if (!video) return failRun(runId, "الفيديو اختفى من قاعدة البيانات");
  if (video.status === "failed") {
    // Failure detected here (the import route fails asynchronously AFTER the
    // hunter's HTTP call already returned 202). If the source was YouTube,
    // it is almost certainly the cloud-IP bot-check → prefer Kick next.
    if (/youtube\.com|youtu\.be/.test(video.sourceUrl ?? "")) {
      await db.setting.upsert({
        where: { key: "hunterYoutubeBlocked" },
        update: { value: new Date().toISOString() },
        create: { key: "hunterYoutubeBlocked", value: new Date().toISOString() },
      }).catch(() => undefined);
      await logRun(runId, "يوتوب كيبلوكي التحميل من هاد الـ IP (bot-check) — Kick غادي يولي فالمقدمة");
    }
    return failRun(runId, "التحميل ولا pipeline فشل على هاد الفيديو");
  }
  if (video.status !== "analyzed") {
    // STALE-PIPELINE RECOVERY: if the pipeline died (server restart, kill
    // switch, crash) its job stays "running" forever and the hunter waits
    // endlessly on "كنتسناو المعالجة". Detect a stale job and auto-resume.
    if (video.status === "processing") {
      const latest = await db.job.findFirst({
        where: { videoId: video.id }, orderBy: { createdAt: "desc" },
      });
      const fresh = !!latest
        && latest.status === "running"
        && Date.now() - latest.updatedAt.getTime() < 8 * 60_000;
      if (!fresh) {
        // PROTECTION: if this video already produced clips (published or
        // scheduled), never re-run the pipeline — a rerun would DELETE those
        // clips and wipe the publishing schedule. Mark it analyzed instead.
        const existingClips = await db.clip.count({ where: { videoId: video.id } });
        const publishedOrScheduled = await db.clip.count({
          where: {
            videoId: video.id,
            OR: [{ youtubeId: { not: null } }, { scheduledAt: { not: null } }],
          },
        });
        if (existingClips > 0) {
          await db.video.update({ where: { id: video.id }, data: { status: "analyzed" } }).catch(() => undefined);
          if (latest && latest.status === "running") {
            await db.job.update({
              where: { id: latest.id },
              data: { status: "failed", error: "stale — but clips already exist; pipeline NOT re-run (schedule protected)" },
            }).catch(() => undefined);
          }
          await logRun(runId, `🛡️ ${existingClips} كليب موجود (${publishedOrScheduled} منشور/مجدول) — ما عاودتش الـpipeline باش ما تتمسحش الجدولة`);
        } else if (!pipelineBusy()) {
          if (latest && latest.status === "running") {
            await db.job.update({
              where: { id: latest.id },
              data: { status: "failed", error: "stale — pipeline died mid-job", message: "☠️ pipeline وقف — كنعاودو نبداو أوتوماتيك" },
            }).catch(() => undefined);
          }
          const job = await db.job.create({
            data: { videoId: video.id, status: "running", stage: "queued", message: "Auto-resume by hunter 🎯" },
          });
          startPipeline(video.id, job.id);
          await logRun(runId, "♻️ pipeline كانت واقفة (سيرفر تعطل) — عاودت بدا أوتوماتيك");
        }
      }
    }
    await db.huntRun.update({
      where: { id: runId },
      data: { message: `كنتسناو المعالجة… (الحالة: ${video.status})`, updatedAt: new Date() },
    });
    return;
  }

  const clips = await db.clip.findMany({
    where: { videoId: video.id, youtubeId: null },
    orderBy: { score: "desc" },
    take: settings.hunterMaxShorts,
  });
  if (clips.length === 0) {
    await db.huntRun.update({
      where: { id: runId },
      data: { status: "completed", stage: "done", message: "المعالجة كملت ولكن ماكاينش كليبات جداد", updatedAt: new Date() },
    });
    return;
  }

  const canPublish = settings.hunterAutoPublish && ytConnected(settings);
  await db.huntRun.update({
    where: { id: runId },
    data: {
      stage: "publish",
      message: canPublish
        ? `كننشر أحسن ${clips.length} Shorts…`
        : ytConnected(settings)
          ? `كنبرمج أحسن ${clips.length} Shorts ف الأوقات الذهبية…`
          : `مصادقة أوتوماتيكية — يوتوب ماشي مربوط باش ينشرو بوحدهم (البرمجة ف الأوقات الذهبية)`,
      updatedAt: new Date(),
    },
  });

  let approved = 0;
  let published = 0;
  for (const [i, clip] of clips.entries()) {
    try {
      const audience = pickAudience(settings.hunterAudience, clip.id);
      const pkg = await applyAudience(clip.id, audience).catch(() => null);
      await db.clip.update({ where: { id: clip.id }, data: { status: "approved" } });
      approved += 1;
      await logRun(runId, `كليبة ${i + 1}: ${audience === "international" ? "🌍" : "🇲🇦"} استهداف + Boost (${pkg?.virality ?? "?"}/100) + مصادقة ✅ score ${Math.round(clip.score)}`);

      if (canPublish) {
        const r = await fetch(`${BASE}/api/clips/${clip.id}/publish`, { method: "POST" }).catch(() => null);
        const d = r ? (await r.json().catch(() => ({}))) : {};
        if (r && r.ok && d.url) {
          published += 1;
          await logRun(runId, `تنشر أوتوماتيك ✅ ${d.url}`);
        } else {
          await logRun(runId, `فشل النشر: ${d.error ?? "network"} — كنبرمجو ف وقت ذهبي`);
          await db.clip.update({ where: { id: clip.id }, data: { scheduledAt: nextSlotDate(AUDIENCE_PACKS[audience].slots[1].hourLocal, i * 2) } });
        }
      } else {
        const slot = bestSlotForPack(AUDIENCE_PACKS[audience]);
        const when = nextSlotDate(slot.hourLocal, i * 2);
        await db.clip.update({ where: { id: clip.id }, data: { scheduledAt: when } });
        await logRun(runId, `متبرمجة ف ${when.toLocaleString("fr-MA")} (${slot.label} — ${slot.reason.split(" — ")[0]})`);
      }
    } catch (e) {
      await logRun(runId, `خطأ ف الكليبة ${i + 1}: ${(e as Error).message}`);
    }
  }

  await db.huntRun.update({
    where: { id: runId },
    data: {
      status: "completed", stage: "done", approved, published,
      message: `كمل ✅ ${approved} Shorts مصادقين · ${published} تنشرو ف يوتوب`,
      updatedAt: new Date(),
    },
  });
  await db.setting.deleteMany({ where: { key: "hunterRetryUntil" } }).catch(() => undefined);
  await db.setting.deleteMany({ where: { key: "hunterYoutubeBlocked" } }).catch(() => undefined);
}

/* ─────────────────────────── background loop ────────────────────────── */

/** 60s tick: finalize finished pipelines → start a new cycle when due. */
export async function hunterTick(): Promise<{ action: string; note?: string }> {
  if (g.__gtaHunter?.ticking) return { action: "busy" };
  g.__gtaHunter = { ...(g.__gtaHunter ?? {}), ticking: true };
  try {
    const settings = await getSettings();
    if (!settings.hunterEnabled) return { action: "disabled" };

    // 1) resume: publish/schedule once the pipeline completed
    const processing = await db.huntRun.findFirst({
      where: { status: "processing" }, orderBy: { createdAt: "desc" },
    });
    if (processing) {
      await finalizeHunt(processing.id, settings);
      return { action: "finalize" };
    }

    // 2) a cycle is already searching/downloading — sanity timeout
    const running = await db.huntRun.findFirst({
      where: { status: "running" }, orderBy: { createdAt: "desc" },
    });
    if (running) {
      if (Date.now() - running.createdAt.getTime() > 40 * 60_000) {
        await failRun(running.id, "timeout — دورة الصيد طويلة بزاف");
      }
      return { action: "wait-running" };
    }

    // 3) interval gate — but a failed download/pipeline opens a 45-min
    //    retry window so the next candidates (Kick fallback) are tried NOW
    const last = await db.huntRun.findFirst({ orderBy: { createdAt: "desc" } });
    const nextDueAt = last
      ? new Date(last.updatedAt).getTime() + settings.hunterIntervalMin * 60_000
      : 0;
    if (last && Date.now() < nextDueAt) {
      if (last.status === "failed" && (await retryWindowActive())) {
        await runHuntCycle(settings);
        return { action: "hunt-retry" };
      }
      return { action: "wait-interval", note: `next hunt at ${new Date(nextDueAt).toISOString()}` };
    }

    await runHuntCycle(settings);
    return { action: "hunt-started" };
  } catch (e) {
    console.error("[hunter] tick error:", e);
    return { action: "error", note: (e as Error).message };
  } finally {
    if (g.__gtaHunter) g.__gtaHunter.ticking = false;
  }
}

/** Arm the singleton interval — called from instrumentation.ts (boot). */
export function ensureHunterLoop(): void {
  if (g.__gtaHunter?.loopStarted) return;
  g.__gtaHunter = { ...(g.__gtaHunter ?? {}), loopStarted: true };
  const timer = setInterval(() => {
    void hunterTick().catch((e) => console.error("[hunter] loop:", (e as Error).message));
  }, 60_000);
  if (typeof timer.unref === "function") timer.unref();
  console.log("[hunter] 🎯 background loop armed — tick every 60s");
}
