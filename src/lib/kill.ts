import { exec } from "child_process";
import { promisify } from "util";
import { db } from "@/lib/db";

const execAsync = promisify(exec);

/**
 * ☠️ KILL SWITCH — one call stops EVERYTHING running in the background:
 *   OS processes (ffmpeg / ffprobe / yt-dlp / python yt_dlp / curl HLS parts)
 *   pipeline jobs, videos stuck "processing"/"downloading", hunter cycles.
 *
 * Rationale: the studio runs yt-dlp downloads and long FFmpeg encodes as
 * detached OS processes. Killing only the DB rows leaves zombie encoders
 * eating CPU — so we kill at BOTH levels (process tree + database state).
 */

const KILL_PATTERNS = [
  "ffmpeg -hide_banner",     // our ffmpeg invocations (avoid killing random system ffmpeg? we own the box — but keep pattern specific to long runs)
  "ffmpeg",                  // any ffmpeg the studio spawned
  "ffprobe",
  "yt-dlp",
  "yt_dlp",                  // python -m yt_dlp
];

/* ── Kill-generation: bumped on every killAllBackground(). Long loops
 * (pipeline cut, GLM batches, import chains) capture the value at start
 * and abort the moment it changes — otherwise the loop keeps spawning
 * new ffmpeg children AFTER the switch was pressed. ── */
const globalForKill = globalThis as unknown as { __gtaKillGen?: number };
if (globalForKill.__gtaKillGen === undefined) globalForKill.__gtaKillGen = 0;

export function currentKillGen(): number {
  return globalForKill.__gtaKillGen!;
}

/** New long task declares it is alive — clears a previous kill request. */
export function clearKillGen(): void {
  globalForKill.__gtaKillGen = 0;
}

/** Throws "killed" when the generation changed since the task started. */
export function assertNotKilled(capturedGen: number): void {
  if (globalForKill.__gtaKillGen !== capturedGen && globalForKill.__gtaKillGen !== 0) {
    throw new Error("☠️ killed by Kill Switch");
  }
}

export interface KillReport {
  killedProcesses: { pid: number; cmd: string }[];
  killedJobs: string[];
  killedVideos: string[];
  killedHuntRuns: string[];
}

export interface KillStatus {
  processes: { pid: number; cmd: string }[];
  runningJobs: { id: string; stage: string; message: string }[];
  processingVideos: { id: string; filename: string; status: string }[];
  runningHunt: { id: string; stage: string; message: string } | null;
  busy: boolean;
}

/** List studio-related background processes (no kill). */
async function listProcesses(): Promise<{ pid: number; cmd: string }[]> {
  const out: { pid: number; cmd: string }[] = [];
  for (const pattern of KILL_PATTERNS) {
    try {
      const { stdout } = await execAsync(`pgrep -af "${pattern}"`, { timeout: 10_000 });
      for (const line of stdout.split("\n")) {
        if (!line.trim()) continue;
        const sp = line.indexOf(" ");
        if (sp < 1) continue;
        const pid = parseInt(line.slice(0, sp), 10);
        const cmd = line.slice(sp + 1).trim();
        if (!Number.isFinite(pid) || pid === process.pid) continue;
        // de-dupe across patterns
        if (!out.some((p) => p.pid === pid)) out.push({ pid, cmd: cmd.slice(0, 160) });
      }
    } catch {
      // pgrep exits 1 when nothing matches — fine
    }
  }
  return out;
}

/** What is running right now (for the UI's kill status panel). */
export async function getKillStatus(): Promise<KillStatus> {
  const [processes, runningJobs, processingVideos, hunt] = await Promise.all([
    listProcesses(),
    db.job.findMany({ where: { status: { in: ["running", "queued"] } }, orderBy: { createdAt: "desc" } }),
    db.video.findMany({ where: { status: { in: ["processing", "downloading"] } }, orderBy: { createdAt: "desc" } }),
    db.huntRun.findFirst({ where: { status: { in: ["running", "processing"] } }, orderBy: { createdAt: "desc" } }),
  ]);
  const queue = (globalThis as unknown as { __gtaQueue?: string | null }).__gtaQueue;
  return {
    processes,
    runningJobs: runningJobs.map((j) => ({ id: j.id, stage: j.stage, message: j.message })),
    processingVideos: processingVideos.map((v) => ({ id: v.id, filename: v.filename.slice(0, 80), status: v.status })),
    runningHunt: hunt ? { id: hunt.id, stage: hunt.stage, message: hunt.message } : null,
    busy: processes.length > 0 || runningJobs.length > 0 || processingVideos.length > 0 || !!hunt || !!queue,
  };
}

/** ☠️ Kill everything. Returns a full report of what died. */
export async function killAllBackground(): Promise<KillReport> {
  const report: KillReport = { killedProcesses: [], killedJobs: [], killedVideos: [], killedHuntRuns: [] };

  // 0) bump the kill-generation FIRST — running loops see it and abort
  //    before spawning any new child process.
  globalForKill.__gtaKillGen = currentKillGen() === 0 ? 1 : currentKillGen() + 1;

  // 1) OS processes first (SIGKILL) — frees CPU immediately, makes the
  //    running pipeline/dl promises throw so their own catch blocks run.
  const procs = await listProcesses();
  for (const p of procs) {
    try {
      await execAsync(`kill -9 ${p.pid}`, { timeout: 5_000 });
      report.killedProcesses.push(p);
    } catch {
      // already dead / race — ignore
    }
  }

  // 2) Reset the pipeline queue singleton so the next job can start at once.
  (globalThis as unknown as { __gtaQueue?: string | null }).__gtaQueue = null;

  // 3) DB: jobs running/queued → failed
  const jobs = await db.job.findMany({ where: { status: { in: ["running", "queued"] } } });
  for (const j of jobs) {
    const log: unknown[] = (() => { try { return JSON.parse(j.stagesLog); } catch { return []; } })();
    log.push({ stage: "killed", progress: j.progress, message: "☠️ تقتل يدويا من القتّال", ts: new Date().toISOString() });
    await db.job.update({
      where: { id: j.id },
      data: { status: "failed", error: "تم القتل يدويا (Kill Switch) ☠️", message: "☠️ تقتل يدويا", stagesLog: JSON.stringify(log.slice(-100)) },
    }).catch(() => undefined);
    report.killedJobs.push(j.id);
  }

  // 4) DB: videos processing/downloading → failed
  const vids = await db.video.findMany({ where: { status: { in: ["processing", "downloading"] } } });
  for (const v of vids) {
    await db.video.update({
      where: { id: v.id },
      data: { status: "failed" },
    }).catch(() => undefined);
    report.killedVideos.push(v.id);
  }

  // 5) DB: hunter cycles running → failed
  const hunts = await db.huntRun.findMany({ where: { status: { in: ["running", "processing"] } } });
  for (const h of hunts) {
    await db.huntRun.update({
      where: { id: h.id },
      data: { status: "failed", message: "☠️ دورة الصيد تقتلت يدويا", updatedAt: new Date() },
    }).catch(() => undefined);
    report.killedHuntRuns.push(h.id);
  }

  // 6) mirror into the server terminal feed
  try {
    const { termLog } = await import("@/lib/term");
    termLog("kill", `☠️ القتّال: ${report.killedProcesses.length} بروصيسوس · ${report.killedJobs.length} جوبات · ${report.killedVideos.length} فيديوات · ${report.killedHuntRuns.length} دورات صيد`, "warn");
  } catch { /* optional */ }

  return report;
}
