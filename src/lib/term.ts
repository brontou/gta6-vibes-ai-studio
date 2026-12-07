import os from "os";
import fs from "fs";
import { exec } from "child_process";
import { promisify } from "util";
import { db } from "@/lib/db";
import { killAllBackground, getKillStatus } from "@/lib/kill";
import { getSettings } from "@/lib/settings";

const execAsync = promisify(exec);

/**
 * 🖥️ SERVER TERMINAL — the studio's real console.
 *  - Server-side ring buffer of EVERYTHING happening (pipeline stages,
 *    downloads, hunter cycles, publishes, kills, uploads).
 *  - Live system stats: CPU %, RAM, disk, uptime, load, processes.
 *  - Interactive commands (/help …) that control the whole server.
 */

export interface TermLine {
  ts: string;
  stage: string;
  msg: string;
  kind?: "info" | "ok" | "err" | "warn" | "cmd" | "out";
}

const MAX_LINES = 600;
const globalForTerm = globalThis as unknown as { __gtaTerm?: TermLine[] };
if (!globalForTerm.__gtaTerm) globalForTerm.__gtaTerm = [];

function stamp(): string {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

/** Append one line to the server terminal feed. */
export function termLog(stage: string, msg: string, kind: TermLine["kind"] = "info"): void {
  const buf = globalForTerm.__gtaTerm!;
  buf.push({ ts: stamp(), stage: stage.slice(0, 16), msg: String(msg).slice(0, 400), kind });
  if (buf.length > MAX_LINES) buf.splice(0, buf.length - MAX_LINES);
}

/** N lines, oldest first. */
export function termLines(n = 120): TermLine[] {
  return globalForTerm.__gtaTerm!.slice(-n);
}

export function termClear(): void {
  globalForTerm.__gtaTerm = [];
}

/* ─────────────────────── system stats ─────────────────────── */

let prevCpu: { idle: number; total: number; at: number } | null = null;

function cpuSample(): { idle: number; total: number } {
  let idle = 0, total = 0;
  for (const c of os.cpus()) {
    for (const k of Object.keys(c.times) as (keyof typeof c.times)[]) total += c.times[k];
    idle += c.times.idle;
  }
  return { idle, total };
}

async function cpuPercent(): Promise<number> {
  const now = Date.now();
  const s = cpuSample();
  if (!prevCpu || now - prevCpu.at < 800) {
    prevCpu = { ...s, at: now };
    // first call: short sleep so we can diff
    await new Promise((r) => setTimeout(r, 250));
    const s2 = cpuSample();
    const dTotal = s2.total - s.total;
    const dIdle = s2.idle - s.idle;
    prevCpu = { ...s2, at: Date.now() };
    return dTotal > 0 ? Math.round((1 - dIdle / dTotal) * 100) : 0;
  }
  const dTotal = s.total - prevCpu.total;
  const dIdle = s.idle - prevCpu.idle;
  prevCpu = { ...s, at: now };
  return dTotal > 0 ? Math.round((1 - dIdle / dTotal) * 100) : 0;
}

async function diskUsage(): Promise<{ totalGb: number; usedGb: number; freeGb: number; percent: number }> {
  try {
    const st = await fs.promises.statfs(process.cwd());
    const total = Number(st.blocks) * Number(st.bsize);
    const free = Number(st.bavail) * Number(st.bsize);
    const used = total - free;
    const gb = (n: number) => Math.round((n / 1024 ** 3) * 10) / 10;
    return { totalGb: gb(total), usedGb: gb(used), freeGb: gb(free), percent: total ? Math.round((used / total) * 100) : 0 };
  } catch {
    return { totalGb: 0, usedGb: 0, freeGb: 0, percent: 0 };
  }
}

/** Studio-related OS processes (ffmpeg / yt-dlp / recordings). */
async function studioProcesses(): Promise<{ pid: number; cmd: string }[]> {
  const out: { pid: number; cmd: string }[] = [];
  for (const pattern of ["ffmpeg", "ffprobe", "yt-dlp", "yt_dlp"]) {
    try {
      const { stdout } = await execAsync(`pgrep -af "${pattern}"`, { timeout: 8_000 });
      for (const line of stdout.split("\n")) {
        if (!line.trim()) continue;
        const sp = line.indexOf(" ");
        const pid = parseInt(line.slice(0, sp), 10);
        if (!Number.isFinite(pid) || pid === process.pid) continue;
        if (!out.some((p) => p.pid === pid)) out.push({ pid, cmd: line.slice(sp + 1).trim().slice(0, 150) });
      }
    } catch { /* no match */ }
  }
  return out;
}

export interface SysStats {
  cpuPercent: number;
  cores: number;
  memTotalMb: number; memUsedMb: number; memPercent: number;
  disk: { totalGb: number; usedGb: number; freeGb: number; percent: number };
  uptimeSec: number;
  load1: number;
  nodeVer: string;
  platform: string;
  processes: { pid: number; cmd: string }[];
}

export async function sysStats(): Promise<SysStats> {
  const [cpuPercent_, disk, processes] = await Promise.all([cpuPercent(), diskUsage(), studioProcesses()]);
  const total = os.totalmem(), free = os.freemem();
  return {
    cpuPercent: cpuPercent_,
    cores: os.cpus().length,
    memTotalMb: Math.round(total / 1024 ** 2),
    memUsedMb: Math.round((total - free) / 1024 ** 2),
    memPercent: Math.round(((total - free) / total) * 100),
    disk,
    uptimeSec: Math.round(os.uptime()),
    load1: Math.round(os.loadavg()[0] * 100) / 100,
    nodeVer: process.version,
    platform: `${os.type()} ${os.arch()}`,
    processes,
  };
}

/* ─────────────────────── commands ─────────────────────── */

function fmtUptime(sec: number): string {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

export async function runCommand(raw: string): Promise<TermLine[]> {
  const out: TermLine[] = [];
  const say = (msg: string, kind: TermLine["kind"] = "out") => out.push({ ts: stamp(), stage: "out", msg, kind });
  const cmd = raw.trim();
  if (!cmd) return out;
  termLog("cmd", cmd, "cmd");
  const [name, ...args] = cmd.replace(/^\//, "").split(/\s+/);

  switch (name.toLowerCase()) {
    case "help": {
      say("📜 الأوامر المتوفرة:", "ok");
      say("/help                — هاد القائمة");
      say("/status              — حالة كاملة: سيرفر، معالجة، صيد، قناة");
      say("/sys                 — موارد الجهاز: CPU · RAM · Disk · Uptime");
      say("/ps                  — البروصيسوس خدامين دابا (ffmpeg · yt-dlp)");
      say("/jobs                — آخر 8 جوبات معالجة");
      say("/videos              — الفيديوات فالمكتبة");
      say("/clips               — إحصاء الكليبات حسب الحالة");
      say("/hunt                — إعدادات القنّاص + آخر الدورات");
      say("/hunt-now            — شغّل دورة صيد دابا");
      say("/boost               — Boost لجميع الكليبات غير المنشورة");
      say("/kill                — ☠️ قتل كلشي فالخلفية");
      say("/settings            — الإعدادات الرئيسية");
      say("/logs [n]            — آخر n سطور من السجل (default 30)");
      say("/clear               — فرّغ الترمينال");
      say("/uptime              — مدة تشغيل الجهاز");
      break;
    }
    case "status": {
      const [stats, settings, st] = await Promise.all([sysStats(), getSettings(), getKillStatus()]);
      say(`🖥️ ${stats.platform} · Node ${stats.nodeVer} · CPU ${stats.cpuPercent}% · RAM ${stats.memPercent}% · Disk ${stats.disk.percent}%`, "ok");
      say(`⚙️ بروصيسوس خدامين: ${stats.processes.length}${st.runningJobs.length ? ` · جوبات: ${st.runningJobs.length}` : ""}${st.runningHunt ? " · 🏹 صيد خدام" : ""}`);
      say(`🎬 قنّاص: ${settings.hunterEnabled ? `مفعّل (كل ${settings.hunterIntervalMin} دقيقة)` : "مطفّي"} · جمهور: ${settings.hunterAudience}`);
      const counts = await db.clip.groupBy({ by: ["status"], _count: { _all: true } });
      say(`📹 كليبات: ${counts.map((c) => `${c.status}=${c._count._all}`).join(" · ") || "والو"}`);
      break;
    }
    case "sys": case "mem": case "cpu": case "disk": {
      const s = await sysStats();
      say(`CPU: ${s.cpuPercent}% على ${s.cores} كور · load ${s.load1}`, "ok");
      say(`RAM: ${s.memUsedMb}MB / ${s.memTotalMb}MB (${s.memPercent}%)`);
      say(`Disk: ${s.disk.usedGb}GB / ${s.disk.totalGb}GB (${s.disk.percent}%) — خاوي ${s.disk.freeGb}GB`);
      say(`Uptime: ${fmtUptime(s.uptimeSec)} · ${s.platform} · Node ${s.nodeVer}`);
      break;
    }
    case "uptime": {
      const s = await sysStats();
      say(`⏱️ الجهاز خدام من: ${fmtUptime(s.uptimeSec)} · السيرفر من: ${fmtUptime(Math.round(process.uptime()))}`, "ok");
      break;
    }
    case "ps": {
      const s = await sysStats();
      if (s.processes.length === 0) say("ماكاين حتى بروصيسوس خدام (ffmpeg/yt-dlp)", "ok");
      for (const p of s.processes) say(`[${p.pid}] ${p.cmd}`);
      break;
    }
    case "jobs": {
      const jobs = await db.job.findMany({ orderBy: { createdAt: "desc" }, take: 8, include: { video: { select: { filename: true } } } });
      if (jobs.length === 0) say("ماكاينش جوبات", "ok");
      for (const j of jobs) say(`${j.status.padEnd(9)} ${j.stage.padEnd(10)} ${Math.round(j.progress)}% · ${j.video.filename.slice(0, 24)} · ${j.message.slice(0, 60)}`);
      break;
    }
    case "videos": {
      const vids = await db.video.findMany({ orderBy: { createdAt: "desc" }, take: 10 });
      if (vids.length === 0) say("المكتبة خاوية", "ok");
      for (const v of vids) say(`${v.status.padEnd(10)} ${Math.round(v.durationSec)}s ${Math.round(v.sizeMb)}MB · ${v.filename.slice(0, 40)}`);
      break;
    }
    case "clips": {
      const counts = await db.clip.groupBy({ by: ["status", "audience"], _count: { _all: true } });
      for (const c of counts) say(`${c.status}${c.audience ? `(${c.audience})` : ""}: ${c._count._all}`);
      if (counts.length === 0) say("ماكاينش كليبات", "ok");
      break;
    }
    case "hunt": {
      const [settings, runs] = await Promise.all([
        getSettings(),
        db.huntRun.findMany({ orderBy: { createdAt: "desc" }, take: 6 }),
      ]);
      say(`🎯 مفعّل: ${settings.hunterEnabled ? "نعم" : "لا"} · keywords: ${settings.hunterKeywords} · minViews: ${settings.hunterMinViews} · كل ${settings.hunterIntervalMin} دقيقة`, "ok");
      say(`🏹 Kick channels: ${settings.hunterKickChannels || "—"} · جمهور: ${settings.hunterAudience} · نشر تلقائي: ${settings.hunterAutoPublish ? "نعم" : "لا"}`);
      for (const r of runs) say(`${r.status.padEnd(10)} ${r.stage.padEnd(9)} ${r.title.slice(0, 40)} · ${r.message.slice(0, 50)}`);
      break;
    }
    case "hunt-now": {
      const busy = await db.huntRun.findFirst({ where: { status: { in: ["running", "processing"] } } });
      if (busy) { say("كاينة دورة خدامة دابا — تسناها", "err"); break; }
      const { runHuntCycle } = await import("@/lib/hunter");
      const settings = await getSettings();
      void runHuntCycle(settings);
      say("🏹 دورة الصيد بدات — تبعها فالترمينال", "ok");
      break;
    }
    case "boost": {
      const { boostClip } = await import("@/lib/boost");
      const clips = await db.clip.findMany({ where: { status: { in: ["pending", "approved"] } }, select: { id: true } });
      let ok = 0;
      for (const c of clips) {
        try { await boostClip(c.id, { force: false }); ok++; } catch { /* keep going */ }
      }
      say(`🚀 تم Boost لـ ${ok}/${clips.length} كليب`, "ok");
      break;
    }
    case "kill": {
      say("☠️ كنقتل كلشي…", "warn");
      const rep = await killAllBackground();
      say(`⚙️ بروصيسوس: ${rep.killedProcesses.length} · جوبات: ${rep.killedJobs.length} · فيديوات: ${rep.killedVideos.length} · صيد: ${rep.killedHuntRuns.length}`, "ok");
      break;
    }
    case "settings": {
      const s = await getSettings() as unknown as Record<string, unknown>;
      const keys = ["chunkSeconds", "clipMinDuration", "clipMaxDuration", "sceneThreshold", "hunterEnabled", "hunterIntervalMin", "hunterAudience", "hunterAutoPublish", "storageProvider"];
      for (const k of keys) if (s[k] !== undefined) say(`${k}: ${String(s[k]).slice(0, 60)}`);
      break;
    }
    case "logs": {
      const n = Math.min(Math.max(parseInt(args[0] ?? "30", 10) || 30, 1), 200);
      for (const l of termLines(n)) out.push({ ts: l.ts, stage: l.stage, msg: l.msg, kind: l.kind });
      break;
    }
    case "clear": {
      termClear();
      say("🗑️ الترمينال تفريغ", "ok");
      break;
    }
    default:
      say(`أمر مجهول: /${name} — كتب /help باش تشوف الأوامر`, "err");
  }
  for (const l of out) termLog(l.stage, l.msg, l.kind);
  return out;
}
