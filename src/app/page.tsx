'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Activity, BadgeCheck, Ban, Check, Clapperboard, Clock, Cloud, CloudUpload, Download, FileVideo,
  Globe, LayoutDashboard, Loader2, Play, RefreshCw, Settings2, Skull, Sparkles,
  Trash2, Upload, Wand2, X, Zap, Scissors, BrainCircuit, Youtube, Rocket, Package, Target, Crosshair,
  Heart, Terminal as TerminalIcon, Send, CloudOff, HardDrive, MessagesSquare,
} from 'lucide-react';

/* ─────────────────────────── types ─────────────────────────── */

interface VideoT {
  id: string; filename: string; durationSec: number; width: number; height: number;
  fps: number; sizeMb: number; status: string; createdAt: string;
  clips?: { id: string; status: string; score: number }[];
  jobs?: JobT[];
}
interface JobT {
  id: string; status: string; stage: string; progress: number; message: string; error?: string | null;
  stagesLog?: unknown; // JSON string or array; entries: {stage,message,ts} or plain strings
}
interface BrowsHuntT {
  kick_channels?: { channel: string; kickUrl: string; vodsUrl: string; cardText: string; gta6: boolean; mixed: boolean }[];
  kick_vods?: { channel: string; url: string; title: string }[];
  youtube?: { url: string; title: string }[];
  query?: string; at?: string;
}

/** Safely parse a job's stagesLog (string | array | garbage) into renderable entries. */
function parseStages(raw: unknown): { stage: string; message: string; ts: string; progress: number }[] {
  try {
    const arr = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(arr)) return [];
    return arr.map((x) =>
      typeof x === "string"
        ? { stage: "", message: x, ts: "", progress: 0 }
        : { stage: String(x.stage ?? ""), message: String(x.message ?? ""), ts: String(x.ts ?? ""), progress: Number(x.progress ?? 0) }
    );
  } catch {
    return [];
  }
}
interface CandidateT {
  id: string; startSec: number; endSec: number; framePath: string;
  heuristicScore: number; glmScore: number | null; glmReason: string | null;
  finalScore: number; selected: boolean;
}
interface ClipT {
  id: string; videoId: string; startSec: number; endSec: number; path: string;
  thumbPath: string; title: string; description: string; hashtags: string;
  score: number; status: string; video?: { filename: string };
  youtubeId?: string | null; publishedAt?: string | null;
  audience?: string | null;
}
interface YtVideoMetaT {
  videoId: string; url: string; kind: string; title: string; channel: string;
  channelUrl: string; thumbnail: string; durationSec: number | null;
  availability: string; liveStatus: string | null; license: string | null;
  wasLive: boolean | null; downloadable: boolean; blockedReason: string | null;
  needsCookies: boolean; source?: string;
}
interface SettingsT {
  clipMinDuration: number; clipMaxDuration: number; chunkSeconds: number;
  sceneThreshold: number; watermarkText: string; outputWidth: number;
  outputHeight: number; maxClips: number; subtitlesEnabled: boolean;
  quality: string; cleanupTmpHours: number; glmTextModel: string;
  glmVisionModel: string; aiEnabled: boolean;
  ytClientId: string; ytClientSecret: string; ytRefreshToken: string;
  ytAccessToken: string; ytPrivacy: string; ytAutoPublish: boolean;
  storageUploadEnabled?: boolean; storageDeleteLocalAfterUpload?: boolean; storageRetentionDays?: number;
  storageAccessKey?: string; storageSecretKey?: string; storageBucket?: string; storageEndpoint?: string;
  browsQuery?: string; browsDashboard?: boolean;
  captionsEnabled?: boolean; verticalFraming?: string;
}
type StorageObjT = { key: string; sizeBytes: number; sizeMb: number; lastModified: string; isVideo: boolean; videoId?: string | null };
type StorageVideoT = {
  id: string; filename: string; status: string; sizeMb: number; durationSec: number;
  createdAt: string; localExists: boolean; storageKey: string | null;
  storageStatus: string; storageUploadedAt: string | null; storageError: string | null;
  uploading: boolean; progress: { kind: string; percent: number; mb: number; totalMb: number } | null;
};
type StorageDataT = {
  configured: boolean; provider: string | null; bucket: string | null; prefix: string | null; endpoint: string | null;
  usage: { objects: number; totalMb: number; videos: number };
  listing: StorageObjT[]; listingError: string | null;
  videos: StorageVideoT[]; staleReset: number;
  settings: { storageUploadEnabled: boolean; storageDeleteLocalAfterUpload: boolean; storageRetentionDays: number };
};
type StorageTestT = { ok: boolean; configured: boolean; provider: string | null; steps: { name: string; ok: boolean; detail: string; ms?: number }[] };
type TgStatusT = {
  enabled: boolean; configured: boolean;
  connection: { ok: boolean; username?: string; error?: string } | null;
  chatId: string; chunkSizeMb: number; deleteLocalAfterUpload: boolean; retentionDays: number;
  controlBot: { configured: boolean; running: boolean; adminPaired: boolean };
  counts: { clips: number; chunks: number; storedBytesMb: number; failed: number; storedClips: number };
  transfers: { ref: string; kind: string; kindOp: string; percent: number; chunksDone: number; chunksTotal: number }[];
  diskFreeGb: number;
  logs: { ts: string; clipRef: string; level: string; message: string }[];
};
type TgClipT = {
  id: string; kind: string; clipId: string; filename: string; sizeMb: number;
  sha256: string; totalChunks: number; uploadedChunks: number; status: string;
  error: string | null; localDeleted: boolean; restoredPath: string | null;
  uploadedAt: string | null; createdAt: string;
  chunks: { index: number; status: string; sizeBytes: number; sha256: string; attempts: number; error: string | null }[];
};
type TgDataT = {
  status: TgStatusT;
  clips: TgClipT[];
  settings: {
    tgStorageEnabled: boolean; tgStorageBotToken: string; tgControlBotToken: string;
    tgChatId: string; tgAdminChatId: string; tgChunkSizeMb: number;
    tgDeleteLocalAfterUpload: boolean; tgRetentionDays: number;
  };
  bot: { running: boolean; adminPaired: boolean; botUsername?: string };
};
type TgTestT = { ok: boolean; steps: { name: string; ok: boolean; detail: string; ms?: number }[] };
type StatsT = {
  videoCount: number; clipCount: number; approved: number; rejected: number;
  pending: number; totalMinutes: number; totalGb: number; avgScore: number;
  pipelineBusy: boolean; failed: number; processing: number;
};

type AudienceKeyT = 'international' | 'arabic';
interface AudiencePackT {
  key: AudienceKeyT; emoji: string; name: string; nameEn: string; badge: string;
  language: string; description: string; uiAccent: string; chipColor: string;
  buttonGradient: string; borderActive: string; sampleTitle: string;
  hashtagCount: number; topHashtags: string[]; hashtags: string[];
  cta: string; slots: { label: string; hourLocal: number; reason: string }[];
  applied: number;
}

/* ─────────────────────── design tokens ─────────────────────── */

const NEON = {
  purple: '#b967ff',
  pink: '#ff2d78',
  orange: '#ff8c42',
};

const SECTIONS = [
  { id: 'dashboard', label: 'لوحة القيادة', icon: LayoutDashboard },
  { id: 'import', label: 'جيب فيديوهات', icon: Upload },
  { id: 'youtube', label: 'استيراد YouTube', icon: Youtube },
  { id: 'analysis', label: 'تحليل AI', icon: BrainCircuit },
  { id: 'highlights', label: 'اللحظات المميزة', icon: Sparkles },
  { id: 'studio', label: 'ستوديو Shorts', icon: Clapperboard },
  { id: 'export', label: 'مركز التصدير', icon: Download },
  { id: 'hunter', label: 'القنّاص الذكي', icon: Crosshair },
  { id: 'schedule', label: 'جدولة النشر', icon: Clock },
  { id: 'storage', label: 'التخزين السحابي', icon: Cloud },
  { id: 'telegram', label: 'تيليجرام سحابي', icon: Send },
  { id: 'brows', label: 'متصفح البحث', icon: Globe },
  { id: 'settings', label: 'الإعدادات', icon: Settings2 },
] as const;

/** Safe JSON parse — the preview proxy can return HTML error pages (that is
 *  the "Unexpected token in JSON" error the user saw on big uploads). */
async function safeJson(r: Response): Promise<Record<string, unknown>> {
  try {
    return (await r.json()) as Record<string, unknown>;
  } catch {
    return { error: 'السيرفر رد جواب ماشي JSON — غالباً الملف كبير بزاف ولا الصفحة وقفات. عاود جرب ولا صغر الفيديو.' };
  }
}

/* ───────────────────── AI TERMINAL (GTA style) ───────────────────── */

interface TermLine { ts: string; stage: string; msg: string; kind?: string }
interface SysStatsT {
  cpuPercent: number; cores: number; memTotalMb: number; memUsedMb: number; memPercent: number;
  disk: { totalGb: number; usedGb: number; freeGb: number; percent: number };
  uptimeSec: number; load1: number; nodeVer: string; platform: string;
  processes: { pid: number; cmd: string }[];
}

function termColor(line: TermLine): string {
  if (line.kind === 'err') return 'text-red-400';
  if (line.kind === 'ok') return 'text-emerald-400';
  if (line.kind === 'warn') return 'text-yellow-400';
  if (line.kind === 'cmd') return 'text-[#ff2d78] font-bold';
  const m = line.msg.toLowerCase() + line.stage.toLowerCase();
  if (/error|failed|فشل/.test(m)) return 'text-red-400';
  if (/glm|ai|metadata|score|reason|cloud|☁️/.test(m)) return 'text-[#ff2d78]';
  if (/download|youtube|yt-dlp|hunt|صيد/.test(m)) return 'text-yellow-400';
  if (/publish|تنشر|youtu.be/.test(m)) return 'text-emerald-400';
  if (/chunk|scene|frame|cut|render|extract|upload/i.test(m)) return 'text-[#ff8c42]';
  return 'text-white/60';
}

const HELP_LINES = [
  '/help — الأوامر · /status — حالة كاملة · /sys — CPU/RAM/Disk',
  '/ps — بروصيسوس · /jobs — جوبات · /videos — مكتبة · /clips — كليبات',
  '/hunt — القنّاص · /hunt-now — صيد دابا · /boost — Boost · /kill — ☠️',
  '/settings — إعدادات · /logs 30 — سجل · /uptime · /clear',
];

function AiTerminal({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const [lines, setLines] = useState<TermLine[]>([]);
  const [stats, setStats] = useState<SysStatsT | null>(null);
  const [cmd, setCmd] = useState('');
  const [hist, setHist] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [helped, setHelped] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/terminal');
      if (!r.ok) return;
      const d = await r.json() as { lines: TermLine[]; stats: SysStatsT };
      setLines(d.lines ?? []); setStats(d.stats ?? null);
    } catch { /* server restart — ignore */ }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), open ? 2500 : 8000);
    return () => clearInterval(t);
  }, [refresh, open]);

  useEffect(() => {
    if (open && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [lines, open]);

  const send = useCallback(async (raw?: string) => {
    const c = (raw ?? cmd).trim();
    if (!c || busy) return;
    const full = c.startsWith('/') ? c : `/${c}`;
    setCmd(''); setBusy(true); setHistIdx(-1);
    setHist((h) => [full, ...h.filter((x) => x !== full)].slice(0, 40));
    try {
      const r = await fetch('/api/terminal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd: full }) });
      const d = await r.json() as { out?: TermLine[]; lines?: TermLine[]; stats?: SysStatsT; error?: string };
      if (d.lines) setLines(d.lines);
      if (d.stats) setStats(d.stats);
      if (!r.ok && d.error) setLines((ls) => [...ls, { ts: '', stage: 'err', msg: d.error!, kind: 'err' }]);
    } catch (e) {
      setLines((ls) => [...ls, { ts: '', stage: 'err', msg: (e as Error).message, kind: 'err' }]);
    } finally { setBusy(false); }
  }, [cmd, busy]);

  // auto /help on first expand
  useEffect(() => {
    if (open && !helped && lines.length === 0) { setHelped(true); void send('/help'); }
  }, [open, helped, lines.length, send]);

  const last = lines.length ? lines[lines.length - 1] : null;
  const bar = (label: string, pct: number, color: string) => (
    <div>
      <div className="mb-1 flex justify-between text-[10px] text-white/50"><span>{label}</span><span className={color}>{pct}%</span></div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(pct, 100)}%`, backgroundColor: 'currentColor', opacity: 0.85 }} />
      </div>
    </div>
  );

  return (
    <div className="fixed inset-x-0 bottom-0 z-40" style={{ direction: 'ltr' }}>
      <div className="mx-auto max-w-[1500px] px-2">
        <div className="overflow-hidden rounded-t-xl border border-b-0 border-[#ff2d78]/40 bg-[#0b0616]/97 shadow-[0_-8px_40px_rgba(255,45,120,0.28)] backdrop-blur">
          {/* header bar — always visible */}
          <button onClick={onToggle}
            className="flex w-full items-center gap-3 bg-gradient-to-r from-[#b967ff] via-[#ff2d78] to-[#ff8c42] px-3 py-1.5 text-left">
            <span className={`h-2 w-2 rounded-full ${busy ? 'animate-ping bg-white' : 'animate-pulse bg-white'}`} />
            <span className="text-[11px] font-black uppercase tracking-widest text-white">SERVER TERMINAL</span>
            <span className="hidden items-center gap-1.5 text-[10px] font-bold text-white/90 sm:flex">
              <span className="rounded bg-black/30 px-1.5 py-0.5">CPU {stats?.cpuPercent ?? '–'}%</span>
              <span className="rounded bg-black/30 px-1.5 py-0.5">RAM {stats?.memPercent ?? '–'}%</span>
              <span className="rounded bg-black/30 px-1.5 py-0.5">DISK {stats?.disk.percent ?? '–'}%</span>
              {stats && stats.processes.length > 0 && <span className="rounded bg-black/40 px-1.5 py-0.5">⚙️ {stats.processes.length}</span>}
            </span>
            <span className="ml-auto hidden max-w-[40%] truncate text-[10px] text-white/80 md:block">
              {last ? `$ ${last.msg.slice(0, 70)}` : '$ /help لعرض الأوامر'}
            </span>
            <span className="text-[10px] font-bold text-white/90">{open ? '▾' : '▴'}</span>
          </button>

          {open && (
            <div className="grid grid-cols-1 md:grid-cols-[1fr_240px]">
              {/* feed + input */}
              <div className="border-white/5 md:border-r">
                <div ref={bodyRef} className="h-[30vh] max-h-[320px] min-h-[180px] space-y-1 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed">
                  {lines.length === 0 && (
                    <div className="text-white/35">
                      $ الترمينال واجد — كل عملية فالستوديو كتبان هنا مباشرة (معالجة، تحميل، صيد، نشر، رفع سحابي…)
                      <div className="mt-1 text-[#b967ff]">{HELP_LINES.map((h) => <div key={h}>{h}</div>)}</div>
                    </div>
                  )}
                  {lines.map((l, i) => (
                    <div key={i} className="flex gap-2">
                      {l.ts && <span className="shrink-0 text-white/25">[{l.ts}]</span>}
                      <span className="shrink-0 text-[#b967ff]">[{l.stage}]</span>
                      <span className={termColor(l)}>{l.msg}</span>
                    </div>
                  ))}
                </div>
                {/* command input */}
                <div className="flex items-center gap-2 border-t border-white/10 bg-black/40 px-3 py-1.5">
                  <span className="font-mono text-[11px] font-bold text-emerald-400">$</span>
                  <input
                    ref={inputRef}
                    value={cmd}
                    onChange={(e) => setCmd(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void send();
                      else if (e.key === 'ArrowUp' && hist.length) {
                        const ni = Math.min(histIdx + 1, hist.length - 1);
                        setHistIdx(ni); setCmd(hist[ni] ?? '');
                      } else if (e.key === 'ArrowDown' && histIdx >= 0) {
                        const ni = histIdx - 1;
                        setHistIdx(ni); setCmd(ni >= 0 ? hist[ni] ?? '' : '');
                      }
                    }}
                    placeholder="كتب أمر… (/help)"
                    className="w-full bg-transparent font-mono text-[11px] text-white placeholder:text-white/25 focus:outline-none"
                  />
                  <button onClick={() => void send()} disabled={busy}
                    className="shrink-0 rounded bg-[#ff2d78]/30 px-2 py-0.5 text-[10px] font-bold text-[#ff2d78] hover:bg-[#ff2d78]/50 disabled:opacity-40">
                    RUN
                  </button>
                  <button onClick={() => void send('/help')}
                    className="shrink-0 rounded bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white/60 hover:bg-white/20">
                    /help
                  </button>
                </div>
              </div>

              {/* live stats column */}
              <div className="hidden space-y-2.5 bg-black/30 px-3 py-2.5 md:block" style={{ direction: 'rtl' }}>
                <div className="text-[10px] font-black uppercase tracking-widest text-white/40">موارد الجهاز</div>
                {bar('CPU', stats?.cpuPercent ?? 0, stats && stats.cpuPercent > 80 ? 'text-red-400' : 'text-emerald-400')}
                {bar('RAM', stats?.memPercent ?? 0, stats && stats.memPercent > 85 ? 'text-red-400' : 'text-[#b967ff]')}
                {bar('Disk', stats?.disk.percent ?? 0, stats && stats.disk.percent > 90 ? 'text-red-400' : 'text-[#ff8c42]')}
                <div className="space-y-0.5 text-[10px] text-white/45">
                  <div>💾 {stats ? `${stats.memUsedMb}/${stats.memTotalMb} MB` : '–'} · قرص خاوي {stats ? stats.disk.freeGb : '–'}GB</div>
                  <div>🧠 {stats?.cores ?? '–'} كور · load {stats?.load1 ?? '–'}</div>
                  <div>⏱️ uptime {stats ? `${Math.floor(stats.uptimeSec / 3600)}h ${Math.floor((stats.uptimeSec % 3600) / 60)}m` : '–'}</div>
                  <div className="truncate">🖥️ {stats?.platform ?? '–'} · Node {stats?.nodeVer ?? '–'}</div>
                </div>
                <div className="text-[10px] font-black uppercase tracking-widest text-white/40">بروصيسوس</div>
                <div className="space-y-0.5 font-mono text-[9px] text-white/50" style={{ direction: 'ltr' }}>
                  {stats && stats.processes.length > 0 ? stats.processes.slice(0, 4).map((p) => (
                    <div key={p.pid} className="truncate text-orange-300" title={p.cmd}>[{p.pid}] {p.cmd}</div>
                  )) : <div className="text-white/25">ماكاين — كلشي واقف</div>}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type SectionId = (typeof SECTIONS)[number]['id'];

/* ─────────────────────── shared UI bits ─────────────────────── */

function NeonCard({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={`rounded-2xl border border-white/10 bg-white/5 shadow-[0_8px_40px_rgba(0,0,0,0.35)] backdrop-blur-md ${className}`}
    >
      {children}
    </div>
  );
}

function SectionTitle({ icon: Icon, title, subtitle }: { icon: React.ElementType; title: string; subtitle: string }) {
  return (
    <div className="mb-6">
      <div className="flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#b967ff] via-[#ff2d78] to-[#ff8c42] shadow-[0_0_20px_rgba(255,45,120,0.35)]">
          <Icon className="h-5 w-5 text-white" />
        </div>
        <div>
          <h2 className="text-xl font-extrabold uppercase tracking-wider text-white">{title}</h2>
          <p className="text-sm text-white/50">{subtitle}</p>
        </div>
      </div>
      <div className="mt-3 h-px w-full bg-gradient-to-l from-transparent via-[#ff2d78]/50 to-transparent" />
    </div>
  );
}

/** Controlled input that auto-saves while you type (debounced) — text can
 *  never get lost by pressing Enter or switching sections before blur. */
function AutoSaveInput({
  value, onSave, placeholder, mono = false, type = 'text',
}: {
  value: string;
  onSave: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
  type?: 'text' | 'password';
}) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { setDraft(value); }, [value]);
  const change = (v: string) => {
    setDraft(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => onSave(v), 600);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    <input
      type={type} value={draft}
      onChange={(e) => change(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') { if (timer.current) clearTimeout(timer.current); onSave(draft); (e.target as HTMLInputElement).blur(); } }}
      placeholder={placeholder}
      className={`w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white placeholder:text-white/25 focus:border-[#ff5fa2] focus:outline-none ${mono ? 'font-mono text-xs' : ''}`}
    />
  );
}

function ScoreRing({ score }: { score: number }) {
  const color = score >= 70 ? NEON.orange : score >= 45 ? NEON.pink : NEON.purple;
  return (
    <div
      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
      style={{ background: `conic-gradient(${color} ${score}%, rgba(255,255,255,0.08) ${score}%)` }}
    >
      <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#171021]">
        {Math.round(score)}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    imported: 'bg-white/10 text-white/70',
    processing: 'bg-[#ff8c42]/20 text-[#ff8c42] animate-pulse',
    analyzed: 'bg-[#b967ff]/20 text-[#b967ff]',
    failed: 'bg-red-500/20 text-red-400',
    pending: 'bg-yellow-500/15 text-yellow-400',
    approved: 'bg-emerald-500/20 text-emerald-400',
    rejected: 'bg-white/10 text-white/40',
    running: 'bg-[#ff8c42]/20 text-[#ff8c42]',
    completed: 'bg-emerald-500/20 text-emerald-400',
  };
  return (
    <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${map[status] ?? 'bg-white/10 text-white/60'}`}>
      {status}
    </span>
  );
}

function fmt(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/* ─────────────────────────── page ─────────────────────────── */

export default function StudioPage() {
  const [section, setSection] = useState<SectionId>('dashboard');
  const [videos, setVideos] = useState<VideoT[]>([]);
  const [stats, setStats] = useState<StatsT | null>(null);
  const [settings, setSettings] = useState<SettingsT | null>(null);
  const [storageData, setStorageData] = useState<StorageDataT | null>(null);
  const [storageTest, setStorageTest] = useState<StorageTestT | null>(null);
  const [storageTesting, setStorageTesting] = useState(false);
  const [storageBusy, setStorageBusy] = useState<string | null>(null);
  const [tgData, setTgData] = useState<TgDataT | null>(null);
  const [tgBusy, setTgBusy] = useState<string | null>(null);
  const [tgTest, setTgTest] = useState<TgTestT | null>(null);
  const [tgTesting, setTgTesting] = useState(false);
  const [fbUp, setFbUp] = useState(false);
  const [fbPct, setFbPct] = useState(0);
  const [fbPhase, setFbPhase] = useState<'local' | 'cloud'>('local');
  const [fbResult, setFbResult] = useState<{ id: string; name: string; cloudOk: boolean; cloudMsg: string } | null>(null);
  const fbRef = useRef<HTMLInputElement>(null);
  const [detail, setDetail] = useState<(VideoT & { candidates?: CandidateT[]; clips?: ClipT[]; jobs?: JobT[] }) | null>(null);
  const [clips, setClips] = useState<ClipT[]>([]);
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [creatingTest, setCreatingTest] = useState(false);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [previewClip, setPreviewClip] = useState<ClipT | null>(null);
  const [clipFilter, setClipFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('all');
  const [ytUrl, setYtUrl] = useState('');
  const [ytMeta, setYtMeta] = useState<YtVideoMetaT | null>(null);
  const [liveMinutes, setLiveMinutes] = useState(1); // 1 دقيقة = وضع التجريب السريع
  const [liveParts, setLiveParts] = useState(1);
  const [liveModal, setLiveModal] = useState(false);
  const [portalReady, setPortalReady] = useState(false);
  useEffect(() => setPortalReady(true), []);
  const [ytAnalyzing, setYtAnalyzing] = useState(false);
  const [ytImporting, setYtImporting] = useState(false);
  const [ytJob, setYtJob] = useState<{ videoId: string; jobId: string } | null>(null);
  const [ytJobStatus, setYtJobStatus] = useState<JobT | null>(null);
  const [ytError, setYtError] = useState<string | null>(null);
  const [termOpen, setTermOpen] = useState(true);
  const [pubId, setPubId] = useState<string | null>(null);
  const [boostingId, setBoostingId] = useState<string | null>(null);
  const [bulkBoosting, setBulkBoosting] = useState(false);
  const [audPacks, setAudPacks] = useState<AudiencePackT[]>([]);
  const [audUntargeted, setAudUntargeted] = useState(0);
  const [audBulk, setAudBulk] = useState<AudienceKeyT | null>(null);
  const [audClipId, setAudClipId] = useState<string | null>(null);
  const [ytChannelInfo, setYtChannelInfo] = useState<{ title: string } | null>(null);
  const [ytChecking, setYtChecking] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const notify = (msg: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 4200);
  };

  /* ☠️ Kill Switch */
  const [killing, setKilling] = useState(false);
  const [bgBusy, setBgBusy] = useState(false);
  const killAll = async () => {
    if (!window.confirm('☠️ متأكد؟ غادي تقتل كلشي: التحميلات، المعالجة، FFmpeg، yt-dlp، ودورة الصيد اللي خدامة؟')) return;
    setKilling(true);
    try {
      const r = await fetch('/api/kill', { method: 'POST' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'فشل القتل');
      const parts = [
        `⚙️ ${d.killedProcesses?.length ?? 0} بروصيسوس`,
        `🎬 ${d.killedJobs?.length ?? 0} جوبات`,
        `📹 ${d.killedVideos?.length ?? 0} فيديوات`,
        `🏹 ${d.killedHuntRuns?.length ?? 0} دورات صيد`,
      ];
      notify(`☠️ القتّال دار الخلاص — ${parts.join(' · ')}`);
      await Promise.all([loadVideos(), loadStats(), loadClips()]);
    } catch (e) {
      notify((e as Error).message || 'فشل القتل', 'err');
    } finally {
      setKilling(false);
    }
  };
  const checkBg = useCallback(async () => {
    try {
      const r = await fetch('/api/kill');
      const d = await r.json();
      setBgBusy(!!d.busy);
    } catch { /* ignore */ }
  }, []);
  useEffect(() => {
    void checkBg();
    const t = setInterval(() => void checkBg(), 6000);
    return () => clearInterval(t);
  }, [checkBg]);

  /* data loading */
  const loadVideos = useCallback(async () => {
    const r = await fetch('/api/videos');
    const d = await r.json();
    setVideos(d.videos ?? []);
  }, []);
  const loadStats = useCallback(async () => {
    const r = await fetch('/api/stats');
    setStats((await r.json()).stats);
  }, []);
  const loadSettings = useCallback(async () => {
    const r = await fetch('/api/settings');
    setSettings((await r.json()).settings);
  }, []);
  const loadStorage = useCallback(async () => {
    const r = await fetch('/api/storage');
    if (r.ok) setStorageData((await r.json()) as StorageDataT);
  }, []);
  /* poll storage dashboard while it is visible (upload/download progress) */
  useEffect(() => {
    if (section !== 'storage') return;
    void loadStorage();
    const t = setInterval(() => void loadStorage(), 2500);
    return () => clearInterval(t);
  }, [section, loadStorage]);

  /* 📦 Telegram Cloud Storage — load + poll while visible */
  const loadTg = useCallback(async () => {
    const r = await fetch('/api/tcse');
    if (r.ok) setTgData((await r.json()) as TgDataT);
  }, []);
  useEffect(() => {
    if (section !== 'telegram') return;
    void loadTg();
    const t = setInterval(() => void loadTg(), 3000);
    return () => clearInterval(t);
  }, [section, loadTg]);
  async function tgAction(label: string, body: Record<string, unknown>, okMsg?: string) {
    setTgBusy(label);
    try {
      const r = await fetch('/api/tcse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await safeJson(r) as Record<string, unknown>;
      if (!r.ok) throw new Error(String(d.error ?? 'فشل الإجراء'));
      if (okMsg) notify(okMsg);
      await loadTg();
      return d;
    } catch (e) {
      notify((e as Error).message || 'فشل', 'err');
      return null;
    } finally {
      setTgBusy(null);
    }
  }
  async function tgPatch(patch: Record<string, unknown>) {
    setTgBusy('patch');
    try {
      const r = await fetch('/api/tcse', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      const d = await safeJson(r) as Record<string, unknown>;
      if (!r.ok) throw new Error(String(d.error ?? 'فشل الحفظ'));
      notify('تسجل ✅');
      await loadTg();
    } catch (e) {
      notify((e as Error).message || 'فشل الحفظ', 'err');
    } finally {
      setTgBusy(null);
    }
  }
  async function tgRunTest() {
    setTgTesting(true); setTgTest(null);
    try {
      const r = await fetch('/api/tcse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'test' }) });
      setTgTest((await r.json()) as TgTestT);
      await loadTg();
    } catch (e) {
      setTgTest({ ok: false, steps: [{ name: 'request', ok: false, detail: (e as Error).message }] });
    } finally {
      setTgTesting(false);
    }
  }

  async function storageRunTest() {
    setStorageTesting(true); setStorageTest(null);
    try {
      const r = await fetch('/api/storage/test', { method: 'POST' });
      setStorageTest((await r.json()) as StorageTestT);
    } catch (e) {
      setStorageTest({ ok: false, configured: true, provider: null, steps: [{ name: 'request', ok: false, detail: (e as Error).message }] });
    } finally {
      setStorageTesting(false);
    }
  }

  async function storageAction(label: string, fn: () => Promise<void>) {
    setStorageBusy(label);
    try { await fn(); await loadStorage(); }
    catch (e) { notify((e as Error).message, 'err'); }
    finally { setStorageBusy(null); }
  }
  const loadClips = useCallback(async () => {
    const r = await fetch('/api/clips');
    setClips((await r.json()).clips ?? []);
  }, []);
  const loadAudience = useCallback(async () => {
    const r = await fetch('/api/audience');
    if (!r.ok) return;
    const d = await r.json();
    setAudPacks((d.packs ?? []) as AudiencePackT[]);
    setAudUntargeted(Number(d.untargeted ?? 0));
  }, []);
  const loadDetail = useCallback(async (id: string) => {
    const r = await fetch(`/api/videos/${id}`);
    if (r.ok) setDetail((await r.json()).video);
  }, []);

  useEffect(() => {
    void loadVideos(); void loadStats(); void loadSettings(); void loadClips(); void loadAudience();
  }, [loadVideos, loadStats, loadSettings, loadClips, loadAudience]);

  /* poll while a pipeline is busy — paused on Settings so typed text is
   * never disturbed by re-renders */
  const activeVideo = videos.find((v) => v.status === 'processing');
  useEffect(() => {
    const t = setInterval(async () => {
      if (section === 'settings' || section === 'schedule') return; // no re-renders while typing/times
      await Promise.all([loadVideos(), loadStats(), loadClips()]);
      if (detail) await loadDetail(detail.id);
      if (activeVideo && section === 'analysis') await loadDetail(activeVideo.id);
    }, 3000);
    return () => clearInterval(t);
  }, [loadVideos, loadStats, loadClips, loadDetail, detail, activeVideo, section]);

  /* ensure the detail object (with candidates) is loaded for analysis/highlights views */
  useEffect(() => {
    if ((section === 'analysis' || section === 'highlights') && !detail && videos.length > 0) {
      void loadDetail(videos[0].id);
    }
  }, [section, detail, videos, loadDetail]);

  /* poll the YouTube import job while it runs */
  useEffect(() => {
    if (!ytJob) return;
    let stop = false;
    const tick = async () => {
      const r = await fetch(`/api/jobs/${ytJob.jobId}`);
      if (!r.ok) return;
      const d = await r.json();
      if (!stop) setYtJobStatus(d.job);
      if (d.job.status === 'completed') {
        stop = true;
        void loadVideos();
      }
    };
    void tick();
    const t = setInterval(tick, 2500);
    return () => { stop = true; clearInterval(t); };
  }, [ytJob, loadVideos]);

  /* actions */
  /** Chunked upload — big files through the preview proxy die as a single
   *  POST (HTML error page, not JSON). We slice the file into ~3 MB chunks
   *  and stream them to /api/videos/chunk, then finalize. */
  async function handleUpload(file: File) {
    setUploading(true);
    setUploadPct(0);
    const id = (globalThis.crypto?.randomUUID?.() ?? `u${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^a-zA-Z0-9_-]/g, '');
    const name = file.name || 'video.mp4';
    const CHUNK = 3 * 1024 * 1024;
    const total = Math.max(1, Math.ceil(file.size / CHUNK));
    try {
      for (let i = 0; i < total; i++) {
        const blob = file.slice(i * CHUNK, Math.min((i + 1) * CHUNK, file.size));
        const r = await fetch(`/api/videos/chunk?id=${id}&i=${i}&name=${encodeURIComponent(name)}`, { method: 'POST', body: blob });
        const d = await safeJson(r);
        if (!r.ok) throw new Error(String(d.error ?? `فشل الشونك ${i + 1}/${total}`));
        setUploadPct(Math.round(((i + 1) / total) * 100));
      }
      const r = await fetch(`/api/videos/chunk?id=${id}&finish=1&name=${encodeURIComponent(name)}`, { method: 'POST' });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل الرفع'));
      const v = d.video as { durationSec?: number } | undefined;
      notify(`تزاد "${file.name}" ✅ (${v?.durationSec != null ? `${Math.round(v.durationSec)} ثانية` : 'سير'})`);
      await loadVideos(); await loadStats();
    } catch (e) {
      void fetch(`/api/videos/chunk?id=${id}`, { method: 'DELETE' }); // cleanup partial upload
      notify((e as Error).message || 'فشل الرفع — عاود جرب', 'err');
    } finally {
      setUploading(false);
      setUploadPct(0);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  /** DIRECT cloud upload — browser → server → Filebase (verified), then the
   *  pipeline can fetch the source back from the cloud and analyze it. */
  async function handleDirectUpload(file: File) {
    setFbUp(true); setFbPct(0); setFbPhase('local'); setFbResult(null);
    try {
      const res = await new Promise<{ video: { id: string; filename: string }; cloud: { ok: boolean; key?: string; error?: string; reason?: string }; deleteLocal?: boolean }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `/api/storage/direct-upload?name=${encodeURIComponent(file.name || 'video.mp4')}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) setFbPct(Math.round((e.loaded / e.total) * 100)); };
        xhr.upload.onload = () => { setFbPct(100); setFbPhase('cloud'); };
        xhr.onload = () => {
          try {
            const d = JSON.parse(xhr.responseText) as { error?: string; video?: { id: string; filename: string }; cloud?: { ok: boolean; key?: string; error?: string; reason?: string }; deleteLocal?: boolean };
            if (xhr.status >= 200 && xhr.status < 300 && d.video) resolve(d as { video: { id: string; filename: string }; cloud: { ok: boolean }; deleteLocal?: boolean });
            else reject(new Error(String(d.error ?? `HTTP ${xhr.status}`)));
          } catch { reject(new Error('رد من السيرفر ماشي JSON')); }
        };
        xhr.onerror = () => reject(new Error('فشل الاتصال بالسيرفر'));
        xhr.send(file);
      });
      const c = res.cloud;
      let msg: string;
      if (c?.ok) {
        msg = res.deleteLocal
          ? 'تصاعد لـ Filebase ✅ (الملف المحلي تحيد — عند التحليل غادي يجي من السحاب تلقائياً)'
          : `تصاعد لـ Filebase ✅ (${c.key ?? 'uploaded'})`;
        notify('الفيديو تصاعد للسحاب مباشرة ✅ — واجد للتحليل', 'ok');
      } else if (c?.reason === 'not-configured') {
        msg = 'تزاد محلياً فقط — Filebase مامربوطش (حط المفاتيح فـ .env ولا التخزين)';
        notify(msg, 'err');
      } else {
        msg = `تزاد محلياً، لكن الرفع للسحاب فشل: ${c?.error ?? 'غير معروف'}`;
        notify(msg, 'err');
      }
      setFbResult({ id: res.video.id, name: res.video.filename, cloudOk: Boolean(c?.ok), cloudMsg: msg });
      await loadVideos(); await loadStats();
    } catch (e) {
      notify((e as Error).message || 'فشل الرفع المباشر', 'err');
    } finally {
      setFbUp(false); setFbPct(0); setFbPhase('local');
      if (fbRef.current) fbRef.current.value = '';
    }
  }

  /** Publish an approved clip to the connected YouTube channel. */
  async function publishClip(c: ClipT) {
    setPubId(c.id);
    try {
      const r = await fetch(`/api/clips/${c.id}/publish`, { method: 'POST' });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل النشر'));
      const url = String(d.url ?? '');
      const updated = d.clip as ClipT | undefined;
      setClips((cs) => cs.map((x) => (x.id === c.id ? { ...x, youtubeId: updated?.youtubeId ?? url.split('/').pop() } : x)));
      notify(`تنشر ف يوتوب ✅ ${url}`);
    } catch (e) {
      notify((e as Error).message || 'فشل النشر', 'err');
    } finally {
      setPubId(null);
    }
  }

  /** Boost a clip: hook title + niche hashtags + virality score + best slot. */
  async function boostClip(id: string, force = false) {
    setBoostingId(id);
    try {
      const r = await fetch(`/api/clips/${id}/boost`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force }),
      });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل الـ Boost'));
      const b = d.boost as { title: string; hashtags: string[]; virality: number; bestSlot: { label: string; reason: string }; changed: boolean };
      setClips((cs) => cs.map((x) => (x.id === id ? { ...x, title: b.title, hashtags: JSON.stringify(b.hashtags) } : x)));
      notify(b.changed
        ? `🚀 Boost مطبق · ${b.virality}/100 انتشار · أفضل وقت: ${b.bestSlot.label} (${b.bestSlot.reason})`
        : 'الـ metadata راه قوية من قبل ✅');
    } catch (e) {
      notify((e as Error).message || 'فشل الـ Boost', 'err');
    } finally {
      setBoostingId(null);
    }
  }

  /** Bulk boost all clips (fills missing metadata, optional force). */
  async function boostAll() {
    setBulkBoosting(true);
    try {
      const r = await fetch('/api/boost/bulk', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
      });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل الـ Boost الجماعي'));
      notify(`🚀 تم Boost لـ ${d.boosted}/${d.total} كليب`);
      // refresh clip list metadata
      const cr = await fetch('/api/clips');
      if (cr.ok) {
        const cd = await safeJson(cr);
        const list = (cd.clips ?? cd) as ClipT[];
        if (Array.isArray(list)) setClips(list);
      }
    } catch (e) {
      notify((e as Error).message || 'فشل الـ Boost الجماعي', 'err');
    } finally {
      setBulkBoosting(false);
    }
  }

  /** Target ONE clip with an audience pack (🌍 international English / 🇲🇦 arabic darija). */
  async function applyAudienceOne(id: string, audience: AudienceKeyT) {
    setAudClipId(id);
    try {
      const r = await fetch('/api/audience', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audience, clipId: id }),
      });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل الاستهداف'));
      const res = (d.results as { clipId: string; title: string; hashtags: string[]; virality: number; bestSlot: { label: string; reason: string } }[])[0];
      setClips((cs) => cs.map((x) => (x.id === id ? { ...x, title: res.title, hashtags: JSON.stringify(res.hashtags), audience } : x)));
      notify(`${audience === 'international' ? '🌍' : '🇲🇦'} الاستهداف مطبق · ${res.virality}/100 انتشار · أفضل وقت: ${res.bestSlot.label} — ${res.bestSlot.reason}`);
      void loadAudience();
    } catch (e) {
      notify((e as Error).message || 'فشل الاستهداف', 'err');
    } finally {
      setAudClipId(null);
    }
  }

  /** Target ALL not-yet-published clips with an audience pack. */
  async function applyAudienceAll(audience: AudienceKeyT) {
    setAudBulk(audience);
    try {
      const r = await fetch('/api/audience', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audience, all: true }),
      });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل الاستهداف الجماعي'));
      notify(`${audience === 'international' ? '🌍' : '🇲🇦'} تم استهداف ${d.applied}/${d.total} كليب للجمهور ${audience === 'international' ? 'العالمي' : 'العربي'} ✅`);
      const cr = await fetch('/api/clips');
      if (cr.ok) {
        const cd = await safeJson(cr);
        const list = (cd.clips ?? cd) as ClipT[];
        if (Array.isArray(list)) setClips(list);
      }
      void loadAudience();
    } catch (e) {
      notify((e as Error).message || 'فشل الاستهداف الجماعي', 'err');
    } finally {
      setAudBulk(null);
    }
  }

  async function checkChannel() {
    setYtChecking(true);
    try {
      const r = await fetch('/api/youtube/channel');
      const d = await safeJson(r);
      if (d.connected) {
        const ch = d.channel as { title: string };
        setYtChannelInfo(ch);
        notify(`القناة مربوطة: ${ch.title} ✅`);
      } else {
        setYtChannelInfo(null);
        throw new Error(String(d.error ?? 'الربط ماشي واجد'));
      }
    } catch (e) {
      notify((e as Error).message || 'فشل فحص القناة', 'err');
    } finally {
      setYtChecking(false);
    }
  }

  async function makeTestVideo() {
    setCreatingTest(true);
    try {
      const r = await fetch('/api/test-video', { method: 'POST' });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل توليد الفيديو'));
      notify('ولّد فيديو تجريبي و تزاد للمكتبة ✅');
      await loadVideos(); await loadStats();
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setCreatingTest(false);
    }
  }

  async function processVideo(id: string) {
    setProcessingId(id);
    try {
      const r = await fetch(`/api/videos/${id}`, { method: 'POST' });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل بداية المعالجة'));
      notify('المعالجة بدات ⚡ — تبّع التقدم فـ تحليل AI ولا فـ الترمينال');
      setSection('analysis');
      await loadVideos(); await loadDetail(id);
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setProcessingId(null);
    }
  }

  async function deleteVideo(id: string) {
    const r = await fetch(`/api/videos/${id}`, { method: 'DELETE' });
    if (!r.ok) { notify('ماقدرتش تحيد — يمكن المعالجة خدامة؟', 'err'); return; }
    if (detail?.id === id) setDetail(null);
    notify('الفيديو و الملفات ديالو تحيدو 🗑️');
    await Promise.all([loadVideos(), loadStats(), loadClips()]);
  }

  async function setClipStatus(id: string, status: 'approved' | 'rejected' | 'pending') {
    setClips((cs) => cs.map((c) => (c.id === id ? { ...c, status } : c)));
    if (detail?.clips) setDetail({ ...detail, clips: (detail.clips as ClipT[]).map((c) => (c.id === id ? { ...c, status } : c)) });
    await fetch(`/api/clips/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    await loadStats();
  }

  async function saveSettings(patch: Partial<SettingsT>) {
    try {
      const r = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setSettings((await r.json()).settings);
      notify('الإعدادات تسجلو ✅');
    } catch {
      notify('فشل تسجيل الإعدادات — عاود جرب', 'err');
    }
  }

  async function analyzeYouTube() {
    setYtError(null); setYtMeta(null); setYtJob(null); setYtJobStatus(null);
    setYtAnalyzing(true);
    try {
      const r = await fetch('/api/youtube/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: ytUrl }),
      });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل التحليل'));
      setYtMeta(d.video as YtVideoMetaT);
      const analyzed = d.video as YtVideoMetaT | undefined;
      // Live Kick channel → open the GTA-style recording planner modal
      if (analyzed?.kind === 'live' && analyzed?.downloadable) setLiveModal(true);
    } catch (e) {
      setYtError((e as Error).message);
    } finally {
      setYtAnalyzing(false);
    }
  }

  async function importYouTube() {
    if (!ytMeta) return;
    setYtError(null);
    setYtImporting(true);
    try {
      const r = await fetch('/api/youtube/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: ytMeta.url, liveMinutes, liveParts }),
      });
      const d = await safeJson(r);
      if (!r.ok) throw new Error(String(d.error ?? 'فشل الاستيراد'));
      setYtJob({ videoId: String(d.videoId), jobId: String(d.jobId) });
      notify('التحميل بدا ⬇️ — التقدم كيبان لتحت و فـ الترمينال');
      await loadVideos();
    } catch (e) {
      setYtError((e as Error).message);
    } finally {
      setYtImporting(false);
    }
  }

  /* derived */
  const latestJobs = useMemo(
    () => new Map(videos.map((v) => [v.id, v.jobs?.[0]] as const)),
    [videos]
  );
  const pendingClips = clips.filter((c) => c.status === 'pending');
  const approvedClips = clips.filter((c) => c.status === 'approved');

  /* ─────────── section renderers ─────────── */

  function DashboardSection() {
    const cards = [
      { label: 'فيديوهات مزدالة', value: stats?.videoCount ?? 0, icon: FileVideo, color: NEON.purple },
      { label: 'Shorts مولدين', value: stats?.clipCount ?? 0, icon: Scissors, color: NEON.pink },
      { label: 'فانتظار الموافقة', value: stats?.pending ?? 0, icon: Activity, color: NEON.orange },
      { label: 'مصادق عليهم', value: stats?.approved ?? 0, icon: BadgeCheck, color: '#34d399' },
      { label: 'معدل تقييم اللحظات', value: stats?.avgScore ?? 0, icon: Zap, color: NEON.orange },
      { label: 'المادة الأصلية (دقائق)', value: `${stats?.totalMinutes ?? 0} min`, icon: Play, color: NEON.purple },
    ];

    /* quick live status for dashboard blocks (hunter + terminal feed) */
    const [hunterInfo, setHunterInfo] = useState<{ enabled: boolean; intervalMin: number; active: boolean } | null>(null);
    const [termLines, setTermLines] = useState<TermLine[]>([]);
    const [dashHunting, setDashHunting] = useState(false);
    useEffect(() => {
      let dead = false;
      (async () => {
        try {
          const [hr, tr] = await Promise.all([fetch('/api/hunter'), fetch('/api/terminal')]);
          if (hr.ok && !dead) {
            const d = await hr.json() as { settings?: { hunterEnabled?: boolean; hunterIntervalMin?: number }; runs?: { status: string }[] };
            setHunterInfo({
              enabled: !!d.settings?.hunterEnabled,
              intervalMin: Number(d.settings?.hunterIntervalMin ?? 0),
              active: Boolean(d.runs?.some((r) => r.status === 'running' || r.status === 'processing')),
            });
          }
          if (tr.ok && !dead) {
            const d = await tr.json() as { lines?: TermLine[] };
            setTermLines((d.lines ?? []).slice(-7));
          }
        } catch { /* ignore */ }
      })();
      return () => { dead = true; };
    }, []);

    const dashHuntNow = async () => {
      setDashHunting(true);
      try {
        const r = await fetch('/api/hunter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'hunt-now' }) });
        const d = await safeJson(r);
        if (!r.ok) throw new Error(String(d.error ?? 'فشل دورة الصيد'));
        notify('🎯 دورة الصيد بدات — تبّعها فالقنّاص');
      } catch (e) { notify((e as Error).message, 'err'); }
      finally { setDashHunting(false); }
    };

    const procVideo = videos.find((v) => v.status === 'processing');
    const procJob = procVideo ? (latestJobs.get(procVideo.id) ?? procVideo.jobs?.[0]) : undefined;
    const procStages = parseStages(procJob?.stagesLog).slice(-4);
    const dashClips = clips.slice(0, 4);

    return (
      <div className="space-y-6">
        <SectionTitle icon={LayoutDashboard} title="لوحة القيادة" subtitle="نظرة عامة على مصنع Shorts ديالك" />

        {/* ── stat cards row ── */}
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
          {cards.map((c, i) => (
            <motion.div key={c.label} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }}>
              <NeonCard className="p-4 transition hover:border-[#ff2d78]/40">
                <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-xl" style={{ backgroundColor: `${c.color}1f` }}>
                  <c.icon className="h-4.5 w-4.5" style={{ color: c.color }} />
                </div>
                <div className="bg-gradient-to-r from-[#ff5fa2] to-[#ff8c42] bg-clip-text text-2xl font-extrabold text-transparent">{c.value}</div>
                <div className="mt-1 text-[11px] uppercase tracking-wide text-white/45">{c.label}</div>
              </NeonCard>
            </motion.div>
          ))}
        </div>

        {/* ── blocks grid ── */}
        <div className="grid gap-5 lg:grid-cols-3">

          {/* IMPORT BLOCK */}
          <NeonCard className="p-5 lg:col-span-2">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#ff2d78]/15"><Upload className="h-4 w-4 text-[#ff5fa2]" /></div>
                <h3 className="text-sm font-bold uppercase tracking-wider text-white/80">جيب فيديوهات</h3>
              </div>
              <button onClick={() => setSection('import')} className="text-xs font-bold uppercase tracking-wider text-[#ff5fa2] hover:text-white">الاستوديو الكامل ←</button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label
                className="flex h-32 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-white/15 bg-black/20 transition hover:border-[#ff2d78] hover:bg-[#ff2d78]/5"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void handleUpload(f); }}
              >
                {uploading ? <Loader2 className="h-7 w-7 animate-spin text-[#ff5fa2]" /> : <Upload className="h-7 w-7 text-white/40" />}
                <span className="text-xs text-white/50">{uploading ? `كنرفع… ${uploadPct}%` : 'كبّط فيديو هنا ولا كليكي'}</span>
                <input ref={fileRef} type="file" accept="video/*" className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleUpload(f); }} />
              </label>
              <div className="flex flex-col justify-between gap-3 rounded-xl border border-white/10 bg-black/20 p-4">
                <p className="text-xs leading-relaxed text-white/50">
                  ماكاينش مادة؟ ولّد فيديو تجريبي، ولا جيب رابط من YouTube / Kick من تاب الاستيراد.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button onClick={makeTestVideo} disabled={creatingTest}
                    className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-3 py-2 text-xs font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(255,45,120,0.35)] transition hover:opacity-90 disabled:opacity-50">
                    {creatingTest ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />} فيديو تجريبي
                  </button>
                  <button onClick={() => setSection('youtube')}
                    className="flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs font-bold text-white/60 transition hover:bg-white/10">
                    <Youtube className="h-3.5 w-3.5" /> استيراد رابط
                  </button>
                </div>
              </div>
            </div>
          </NeonCard>

          {/* PIPELINE PROGRESS BLOCK */}
          <NeonCard className="p-5">
            <div className="mb-4 flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#ff8c42]/15"><BrainCircuit className="h-4 w-4 text-[#ff8c42]" /></div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-white/80">تقدم المعالجة</h3>
            </div>
            {procVideo && procJob ? (
              <div className="space-y-3">
                <div className="truncate text-xs font-bold text-white">{procVideo.filename}</div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/5">
                  <motion.div
                    className="h-full rounded-full bg-gradient-to-r from-[#b967ff] via-[#ff2d78] to-[#ff8c42] shadow-[0_0_12px_rgba(255,45,120,0.5)]"
                    animate={{ width: `${procJob.progress ?? 0}%` }}
                    transition={{ duration: 0.6 }} />
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="truncate text-white/55">{procJob.message ?? '…'}</span>
                  <span className="font-bold text-white/85">{procJob.progress ?? 0}%</span>
                </div>
                <div className="space-y-1 rounded-lg bg-black/30 p-2 font-mono text-[10px] leading-relaxed">
                  {procStages.map((s, i) => (
                    <div key={i} className="flex gap-1.5 truncate text-white/55"><span className="text-[#ff8c42]">[{s.stage}]</span> {s.message}</div>
                  ))}
                </div>
                <button onClick={() => setSection('analysis')} className="text-xs font-bold uppercase tracking-wider text-[#ff5fa2] hover:text-white">تحليل AI →</button>
              </div>
            ) : (
              <div className="space-y-3 text-xs text-white/45">
                <div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-emerald-400" /> المعالجة واقفة — جيب فيديو باش تبدا</div>
                <div className="flex flex-wrap gap-1.5 text-[10px] font-bold uppercase tracking-wider">
                  {['Import', 'Chunk', 'Scenes', 'GLM', 'Cut 9:16'].map((s) => (
                    <span key={s} className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-white/60">{s}</span>
                  ))}
                </div>
              </div>
            )}
          </NeonCard>

          {/* SHORTS STUDIO BLOCK */}
          <NeonCard className="p-5 lg:col-span-2">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#ff2d78]/15"><Clapperboard className="h-4 w-4 text-[#ff5fa2]" /></div>
                <h3 className="text-sm font-bold uppercase tracking-wider text-white/80">ستوديو Shorts</h3>
                {pendingClips.length > 0 && <span className="rounded-full bg-[#ff8c42] px-2 py-0.5 text-[10px] font-bold text-white">{pendingClips.length} فانتظار</span>}
              </div>
              <div className="flex gap-2">
                <button onClick={() => setSection('schedule')} className="text-xs font-bold uppercase tracking-wider text-white/50 hover:text-white">الجدولة ←</button>
                <button onClick={() => setSection('studio')} className="text-xs font-bold uppercase tracking-wider text-[#ff5fa2] hover:text-white">الاستوديو الكامل ←</button>
              </div>
            </div>
            {dashClips.length === 0 ? (
              <p className="rounded-xl border border-white/5 bg-black/20 px-4 py-6 text-center text-sm text-white/40">مازال ماكاينش Shorts — عالج فيديو أولا.</p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {dashClips.map((c) => (
                  <div key={c.id} className="group overflow-hidden rounded-xl border border-white/10 bg-black/30">
                    <button onClick={() => setPreviewClip(c)} className="relative block aspect-[9/13] w-full bg-black">
                      <img src={`/api/files/${c.thumbPath.replace(/^.*storage\//, '').replace(/^\/+/, '')}`}
                        alt={c.title || 'Short thumbnail'} className="h-full w-full object-cover transition group-hover:scale-105" />
                      <span className="absolute left-1.5 top-1.5 rounded-full bg-gradient-to-r from-[#ff2d78] to-[#ff8c42] px-2 py-0.5 text-[10px] font-black text-white shadow-[0_0_10px_rgba(255,45,120,0.45)]">
                        {Math.round(c.score)}
                      </span>
                      <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition group-hover:opacity-100">
                        <Play className="h-5 w-5 text-white" />
                      </span>
                    </button>
                    <div className="space-y-1.5 p-2.5">
                      <div className="truncate text-[11px] font-bold text-white">{c.title || 'بلا عنوان'}</div>
                      <div className="flex gap-1.5">
                        {c.status === 'pending' && (
                          <button onClick={() => void setClipStatus(c.id, 'approved')}
                            className="flex-1 rounded-md bg-emerald-500/20 px-1.5 py-1.5 text-[10px] font-bold text-emerald-400 hover:bg-emerald-500/30">وافق</button>
                        )}
                        {c.status === 'approved' && !c.youtubeId && (
                          <button onClick={() => void publishClip(c)} disabled={pubId === c.id}
                            className="flex flex-1 items-center justify-center gap-1 rounded-md bg-gradient-to-r from-[#ff8c42] to-[#ff2d78] px-1.5 py-1.5 text-[10px] font-bold text-white disabled:opacity-40">
                            {pubId === c.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Youtube className="h-3 w-3" />} انشر
                          </button>
                        )}
                        {c.youtubeId && (
                          <a href={`https://youtube.com/shorts/${c.youtubeId}`} target="_blank" rel="noreferrer"
                            className="flex-1 rounded-md bg-emerald-500/15 px-1.5 py-1.5 text-center text-[10px] font-bold text-emerald-400">منشور ✓</a>
                        )}
                        {c.status === 'pending' && (
                          <button onClick={() => void setClipStatus(c.id, 'rejected')}
                            className="rounded-md bg-white/5 px-2 py-1.5 text-[10px] font-bold text-white/50 hover:bg-white/10">✕</button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </NeonCard>

          {/* HUNTER BLOCK */}
          <NeonCard className="p-5">
            <div className="mb-4 flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#b967ff]/15"><Crosshair className="h-4 w-4 text-[#b967ff]" /></div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-white/80">القنّاص الذكي</h3>
            </div>
            <div className="mb-3 flex items-center gap-2 text-xs">
              {hunterInfo ? (
                <>
                  <span className={`h-2 w-2 rounded-full ${hunterInfo.active ? 'animate-pulse bg-[#ff8c42]' : hunterInfo.enabled ? 'bg-emerald-400' : 'bg-white/30'}`} />
                  <span className="text-white/60">
                    {hunterInfo.active ? 'دورة صيد خدامة دابا' : hunterInfo.enabled ? `شاعل · كل ${hunterInfo.intervalMin} دقيقة` : 'الصيد واقف'}
                  </span>
                </>
              ) : <span className="text-white/35">…</span>}
            </div>
            <p className="mb-4 text-xs leading-relaxed text-white/45">يقلب على أحسن بثوث GTA 6، يحملهم، يقادهم Shorts وينشرهم بوحدو.</p>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => void dashHuntNow()} disabled={dashHunting || hunterInfo?.active}
                className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#ff8c42] to-[#ff2d78] px-3 py-2 text-xs font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(255,45,120,0.35)] disabled:opacity-40">
                {dashHunting || hunterInfo?.active ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />} صيد دابا
              </button>
              <button onClick={() => setSection('hunter')}
                className="flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs font-bold text-white/60 transition hover:bg-white/10">
                <Crosshair className="h-3.5 w-3.5" /> لوحة القنّاص
              </button>
            </div>
          </NeonCard>

          {/* 🌐 BROWS CARD — compact, full manager in its own section */}
          {settings?.browsDashboard !== false && (
            <NeonCard className="p-5">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#42c8ff]/15"><Globe className="h-4 w-4 text-[#42c8ff]" /></div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-white/80">Brows — بحث بمتصفح حقيقي</h3>
                </div>
                <button onClick={() => setSection('brows')} className="text-xs font-bold uppercase tracking-wider text-[#42c8ff] hover:text-white">مدير المتصفح ←</button>
              </div>
              <p className="mb-3 text-xs leading-relaxed text-white/45">browser-use كيفتح Chromium ويدور على Kick وYouTube على محتوى GTA VI. البحث الكامل، النتائج والاستيراد كاينين فـ <b className="text-[#42c8ff]">متصفح البحث</b>.</p>
              <button onClick={() => setSection('brows')}
                className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#42c8ff] to-[#b967ff] px-3.5 py-2 text-xs font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(66,200,255,0.3)]">
                <Globe className="h-3.5 w-3.5" /> افتح المدير
              </button>
            </NeonCard>
          )}

          {/* VIDEOS BLOCK */}
          <NeonCard className="p-5">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#ff2d78]/15"><FileVideo className="h-4 w-4 text-[#ff5fa2]" /></div>
                <h3 className="text-sm font-bold uppercase tracking-wider text-white/80">آخر الفيديوهات</h3>
              </div>
              <button onClick={() => setSection('import')} className="text-xs font-bold uppercase tracking-wider text-[#ff5fa2] hover:text-white">+ زييد</button>
            </div>
            {videos.length === 0 ? (
              <p className="text-sm text-white/40">مازال ماكاينش فيديوهات فالمكتبة.</p>
            ) : (
              <div className="space-y-2.5">
                {videos.slice(0, 4).map((v) => (
                  <div key={v.id} className="flex items-center justify-between gap-2 rounded-xl border border-white/5 bg-black/30 px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-white">{v.filename}</div>
                      <div className="text-[10px] text-white/40">{fmt(v.durationSec)} · {v.sizeMb} MB</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <StatusBadge status={v.status} />
                      <button onClick={() => processVideo(v.id)} disabled={processingId !== null || v.status === 'processing'}
                        className="rounded-md bg-gradient-to-r from-[#ff8c42] to-[#ff2d78] p-1.5 text-white disabled:opacity-40" title="عالج">
                        {v.status === 'processing' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                      </button>
                      <button onClick={() => deleteVideo(v.id)} className="rounded-md border border-white/10 p-1.5 text-white/50 hover:text-red-400" title="حيد">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </NeonCard>

          {/* SETTINGS BLOCK */}
          <NeonCard className="p-5">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#b967ff]/15"><Settings2 className="h-4 w-4 text-[#b967ff]" /></div>
                <h3 className="text-sm font-bold uppercase tracking-wider text-white/80">إعدادات سريعة</h3>
              </div>
              <button onClick={() => setSection('settings')} className="text-xs font-bold uppercase tracking-wider text-[#ff5fa2] hover:text-white">الكل ←</button>
            </div>
            {settings ? (
              <div className="space-y-2">
                {([
                  { key: 'aiEnabled', label: 'طبقة AI (GLM)', on: settings.aiEnabled },
                  { key: 'ytAutoPublish', label: 'النشر التلقائي', on: settings.ytAutoPublish },
                  { key: 'subtitlesEnabled', label: 'الترجمة النصية', on: settings.subtitlesEnabled },
                ] as const).map((t) => (
                  <div key={t.key} className="flex items-center justify-between rounded-xl border border-white/5 bg-black/30 px-3 py-2">
                    <span className="text-xs text-white/65">{t.label}</span>
                    <button onClick={() => void saveSettings({ [t.key]: !t.on } as Partial<SettingsT>)}
                      className={`rounded-full px-3 py-1 text-[10px] font-bold uppercase ${t.on ? 'bg-emerald-500/20 text-emerald-400' : 'bg-white/10 text-white/40'}`}>
                      {t.on ? 'خدّام' : 'واقف'}
                    </button>
                  </div>
                ))}
              </div>
            ) : <Loader2 className="h-5 w-5 animate-spin text-white/30" />}
          </NeonCard>

          {/* TERMINAL FEED BLOCK */}
          <NeonCard className="overflow-hidden p-0">
            <div className="flex items-center justify-between bg-gradient-to-r from-[#b967ff]/15 via-[#ff2d78]/10 to-transparent px-4 py-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#ff2d78]/15"><TerminalIcon className="h-4 w-4 text-[#ff5fa2]" /></div>
                <h3 className="text-sm font-bold uppercase tracking-wider text-white/80">الترمينال المباشر</h3>
              </div>
              <button onClick={() => setTermOpen(true)} className="rounded-lg bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white/60 hover:bg-white/10">افتح الكامل</button>
            </div>
            <div dir="ltr" className="max-h-44 space-y-1 overflow-y-auto bg-black/40 px-4 py-3 font-mono text-[10px] leading-relaxed">
              {termLines.length === 0 && <div className="text-white/30">$ ولا شي حاجة فالترمينال…</div>}
              {termLines.map((l, i) => (
                <div key={i} className="flex gap-1.5 truncate">
                  {l.ts && <span className="shrink-0 text-white/25">[{l.ts}]</span>}
                  <span className="shrink-0 text-[#b967ff]">[{l.stage}]</span>
                  <span className={termColor(l)}>{l.msg}</span>
                </div>
              ))}
            </div>
          </NeonCard>
        </div>
      </div>
    );
  }

  function ImportSection() {
    return (
      <div className="space-y-6">
        <SectionTitle icon={Upload} title="جيب فيديوهات" subtitle="زيد مادة ديالك — حتى بثوث ديال 7 سوايفي (الوكيل المحلي مزيان للطوال)" />
        <div className="grid gap-6 lg:grid-cols-2">
          <NeonCard className="p-6">
            <h3 className="mb-2 text-sm font-bold uppercase tracking-wider text-white/80">رفع من الجهاز</h3>
            <p className="mb-4 text-sm text-white/50">MP4 / MKV / MOV / WebM — الملفات المكررة كيتفحصو تلقائياً بالبصمة ديال المحتوى.</p>
            <label
              className="flex h-32 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-white/15 transition hover:border-[#ff2d78] hover:bg-[#ff2d78]/5"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void handleUpload(f); }}
            >
              {uploading ? <Loader2 className="h-8 w-8 animate-spin text-[#ff2d78]" /> : <Upload className="h-8 w-8 text-white/40" />}
              <span className="text-sm text-white/50">{uploading ? `كنرفع… ${uploadPct}%` : 'كبّط فيديو هنا ولا كليكي باش تختار'}</span>
              <input
                ref={fileRef} type="file" accept="video/*" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleUpload(f); }}
              />
            </label>
          </NeonCard>
          <NeonCard className="p-6 lg:col-span-2 border-[#3ef2d0]/30">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80">
              <CloudUpload className="h-4 w-4 text-[#3ef2d0]" /> رفع مباشر لـ Filebase — سحابة أولاً
            </h3>
            <p className="mb-4 text-sm text-white/50">
              الفيديو كيتصاعد <b className="text-[#3ef2d0]">نش لـ Filebase</b> مع التحقق (multipart)، والملف المحلي كيتحيد
              غير من بعد ما يأكد الرفع. ملي تحلّل، المصدر كيجي من السحاب تلقائياً — ماكاينش تحميل مكرر.
            </p>
            <label
              className="flex h-28 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#3ef2d0]/30 transition hover:border-[#3ef2d0] hover:bg-[#3ef2d0]/5"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void handleDirectUpload(f); }}
            >
              {fbUp
                ? <Loader2 className="h-7 w-7 animate-spin text-[#3ef2d0]" />
                : <CloudUpload className="h-7 w-7 text-[#3ef2d0]/60" />}
              <span className="text-sm text-white/60">
                {fbUp
                  ? fbPhase === 'local'
                    ? `كنرفعو للسيرفر… ${fbPct}%`
                    : 'كنتصاعدوه لـ Filebase وكنتحققو من السلامة…'
                  : 'كبّط فيديو هنا — يتصاعد مباشرة للسحاب'}
              </span>
              <div className="h-1.5 w-2/3 overflow-hidden rounded-full bg-white/10">
                <div className="h-full rounded-full bg-gradient-to-r from-[#3ef2d0] to-[#b967ff] transition-all" style={{ width: `${fbPct}%` }} />
              </div>
              <input
                ref={fbRef} type="file" accept="video/*" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleDirectUpload(f); }}
              />
            </label>
            {fbResult && (
              <div className={`mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 ${fbResult.cloudOk ? 'border-[#3ef2d0]/40 bg-[#3ef2d0]/5' : 'border-amber-400/40 bg-amber-400/5'}`}>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-white">{fbResult.name}</p>
                  <p className={`text-xs ${fbResult.cloudOk ? 'text-[#3ef2d0]' : 'text-amber-300'}`}>{fbResult.cloudMsg}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    onClick={() => void processVideo(fbResult.id)}
                    className="flex items-center gap-2 rounded-lg bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-4 py-2 text-xs font-bold uppercase tracking-wider text-white transition hover:opacity-90"
                  >
                    <Zap className="h-3.5 w-3.5" /> حلّل دابا (جلب من السحاب + تحليل)
                  </button>
                  <button
                    onClick={() => setSection('storage')}
                    className="flex items-center gap-2 rounded-lg border border-white/20 px-4 py-2 text-xs font-bold text-white/70 transition hover:bg-white/10"
                  >
                    <Cloud className="h-3.5 w-3.5" /> التخزين
                  </button>
                </div>
              </div>
            )}
          </NeonCard>
          <NeonCard className="p-6">
            <h3 className="mb-2 text-sm font-bold uppercase tracking-wider text-white/80">فيديو تجريبي</h3>
            <p className="mb-4 text-sm text-white/50">
              ماكاينش مادة؟ ولّد فيديو تجريبي ديال 45 ثانية و شغّل عليه المعالجة الكاملة.
            </p>
            <button
              onClick={makeTestVideo} disabled={creatingTest}
              className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-5 py-3 text-sm font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(255,45,120,0.35)] transition hover:opacity-90 disabled:opacity-50"
            >
              {creatingTest ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
              ولّد فيديو تجريبي
            </button>
            <p className="mt-4 text-xs leading-relaxed text-white/35">
              عالج غير الفيديوهات اللي كتملكها ولا المرخصة ليك. النظام ماينشر والو تلقائياً — كل Short كينتظر موافقتك فـ ستوديو Shorts.
            </p>
          </NeonCard>
        </div>

        <NeonCard className="p-6">
          <h3 className="mb-4 text-sm font-bold uppercase tracking-wider text-white/80">المكتبة ({videos.length})</h3>
          <div className="max-h-96 space-y-3 overflow-y-auto pr-1">
            {videos.length === 0 && <p className="text-sm text-white/40">مازال والو مزدال.</p>}
            {videos.map((v) => (
              <div key={v.id} className="flex items-center justify-between gap-3 rounded-xl border border-white/5 bg-black/30 px-4 py-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-white">{v.filename}</div>
                  <div className="text-xs text-white/40">{fmt(v.durationSec)} · {v.width}×{v.height} · {v.fps} fps · {v.sizeMb} MB</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <StatusBadge status={v.status} />
                  <button
                    onClick={() => processVideo(v.id)} disabled={processingId !== null || v.status === 'processing'}
                    className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#ff8c42] to-[#ff2d78] px-3 py-2 text-xs font-bold uppercase tracking-wider text-white disabled:opacity-40"
                  >
                    {v.status === 'processing' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                    عالج
                  </button>
                  <button onClick={() => { setDetail(null); loadDetail(v.id).then(() => setSection('analysis')); }}
                    className="rounded-lg border border-white/10 p-2 text-white/60 hover:text-white" title="فحص">
                    <Activity className="h-3.5 w-3.5" />
                  </button>
                  <button onClick={() => deleteVideo(v.id)}
                    className="rounded-lg border border-white/10 p-2 text-white/60 hover:text-red-400" title="حيد">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </NeonCard>
      </div>
    );
  }

  function AnalysisSection() {
    const target = detail ?? videos.find((v) => v.status === 'processing') ?? videos[0];
    const job = target ? (latestJobs.get(target.id) ?? target.jobs?.[0]) : undefined;
    const stages = parseStages(job?.stagesLog);
    return (
      <div className="space-y-6">
        <SectionTitle icon={BrainCircuit} title="تحليل AI" subtitle="التقدم المباشر — تقسيم، كشف المشاهد، تقييم اللقطات بـ GLM" />
        {!target ? (
          <NeonCard className="p-8 text-center text-sm text-white/40">جيب فيديو أولا.</NeonCard>
        ) : (
          <>
            <NeonCard className="p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-lg font-bold text-white">{target.filename}</div>
                  <div className="text-xs text-white/40">
                    {fmt(target.durationSec)} · {target.width}×{target.height} · {target.sizeMb} MB · hash {target.id.slice(0, 8)}…
                  </div>
                </div>
                <StatusBadge status={target.status} />
              </div>
              <div className="h-3 w-full overflow-hidden rounded-full bg-white/5">
                <motion.div
                  className="h-full rounded-full bg-gradient-to-r from-[#b967ff] via-[#ff2d78] to-[#ff8c42] shadow-[0_0_12px_rgba(255,45,120,0.5)]"
                  animate={{ width: `${job?.progress ?? 0}%` }}
                  transition={{ duration: 0.6 }}
                />
              </div>
              <div className="mt-3 flex items-center justify-between text-xs">
                <span className="text-white/60">{job?.message ?? 'مازال ماكاينش معالجة — ضغط "عالج" فـ جيب فيديوهات.'}</span>
                <span className="font-bold text-white/80">{job?.progress ?? 0}%</span>
              </div>
              {job?.error && (
                <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  مشكل: {job.error}
                </div>
              )}
            </NeonCard>

            <div className="grid gap-6 lg:grid-cols-2">
              <NeonCard className="p-6">
                <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white/80">سجل المراحل</h3>
                <div className="max-h-72 space-y-2 overflow-y-auto pr-1 font-mono text-xs">
                  {stages.length === 0 && <p className="text-white/35">مازال ماكاينش مراحل مسجلة.</p>}
                  {stages.map((s, i) => (
                    <div key={i} className="flex gap-2 text-white/60">
                      <span className="shrink-0 text-[#ff8c42]">[{new Date(s.ts).toLocaleTimeString()}]</span>
                      <span className="text-[#b967ff]">{s.stage}</span>
                      <span className="text-white/70">{s.message}</span>
                    </div>
                  ))}
                </div>
              </NeonCard>
              <NeonCard className="p-6">
                <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white/80">كيفاش خدام الذكاء الاصطناعي</h3>
                <ul className="space-y-2 text-sm leading-relaxed text-white/55">
                  <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> FFmpeg كيفحص الفيديو الكامل على تغييرات المشاهد.</li>
                  <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> كيتستخرج فريم واحد ممثل لكل نافذة مرشحة.</li>
                  <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> حتى 6 فريمات كيتصيفطو لـ GLM vision للتقييم من 0 لـ 100 — GLM عمرو كيشوف الفيديو كامل، غير هاد الفريمات.</li>
                  <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> التقييم الاستدلالي (تباين، كثافة المشاهد) كيدمج مع تقييم AI: 40% استدلالي + 60% GLM.</li>
                  <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> إلا GLM ماكاينش، التقييم كيرجع بصمت للاستدلالي و العناوين كيستعملو قيم افتراضية.</li>
                </ul>
              </NeonCard>
            </div>
          </>
        )}
      </div>
    );
  }

  function HighlightsSection() {
    const target = detail ?? videos.find((v) => (v as VideoT & { candidates?: CandidateT[] }).candidates?.length) ?? videos[0];
    const candidates = (target as VideoT & { candidates?: CandidateT[] })?.candidates ?? [];
    return (
      <div className="space-y-6">
        <SectionTitle icon={Sparkles} title="اللحظات المميزة" subtitle="اللحظات المرشحة مرتبة بتقييم استدلالي + GLM مدمج" />
        {!target ? (
          <NeonCard className="p-8 text-center text-sm text-white/40">مازال ماكاينش فيديوهات محلولة.</NeonCard>
        ) : (
          <NeonCard className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <div className="text-sm text-white/60">{target.filename}</div>
              <div className="text-xs text-white/40">{candidates.length} مقاطع · كاملين معروضين</div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {candidates.map((c) => (
                <motion.div key={c.id} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }}
                  className="rounded-xl border border-white/10 bg-black/30 p-3">
                  <div className="flex gap-3">
                    <img src={`/api/files/${c.framePath.replace(/^.*storage\//, '').replace(/^\/+/, '')}`} alt={`Frame at ${fmt(c.startSec)}`}
                      className="h-20 w-32 shrink-0 rounded-lg object-cover" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-bold text-white">{fmt(c.startSec)} → {fmt(c.endSec)}</span>
                        <ScoreRing score={c.finalScore} />
                      </div>
                      <div className="mt-1 text-[11px] text-white/45">
                        استدلالي {c.heuristicScore}{c.glmScore !== null ? ` · GLM ${c.glmScore}` : ' · GLM ماكاينش'}
                      </div>
                      {c.glmReason && <div className="mt-1 line-clamp-2 text-[11px] italic text-white/50">“{c.glmReason}”</div>}
                    </div>
                  </div>
                </motion.div>
              ))}
              {candidates.length === 0 && <p className="text-sm text-white/40">شغل المعالجة باش تخرج اللحظات المرشحة.</p>}
            </div>
          </NeonCard>
        )}
      </div>
    );
  }

  function ShortsStudioSection() {
    return (
      <div className="space-y-6">
        <SectionTitle icon={Clapperboard} title="ستوديو Shorts" subtitle="عاين، وافق ولا رفض الـ Shorts العمودية المولدة" />
        <div className="flex flex-wrap gap-2">
          {(['pending', 'approved', 'rejected', 'all'] as const).map((f) => (
            <button key={f}
              onClick={() => setClipFilter(f)}
              className={`rounded-full border px-4 py-1.5 text-xs font-bold uppercase tracking-wider transition ${
                clipFilter === f ? 'border-[#ff2d78] bg-[#ff2d78]/20 text-white' : 'border-white/10 bg-white/5 text-white/60 hover:text-white'
              }`}>
              {f === 'pending' ? 'فانتظار' : f === 'approved' ? 'مصادق عليهم' : f === 'rejected' ? 'مرفوضين' : 'الكل'} ({f === 'all' ? clips.length : clips.filter((c) => c.status === f).length})
            </button>
          ))}
          <button onClick={() => void boostAll()} disabled={bulkBoosting || clips.length === 0}
            className="ml-auto flex items-center gap-1.5 rounded-full border border-[#2fe6c8]/40 bg-[#2fe6c8]/10 px-4 py-1.5 text-xs font-bold text-[#3ef2d0] hover:bg-[#2fe6c8]/20 disabled:opacity-50">
            {bulkBoosting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Rocket className="h-3.5 w-3.5" />}
            🚀 Boost الكل (SEO)
          </button>
        </div>
        <div className="text-[11px] text-white/35">
          💡 Boost كيزيد عنوان تشويقي + هاشتاغات النيش (#GTA6 #GamingShorts...) + CTA — النشر كيعتمد عليهم أوتوماتيك إلا كان الـ metadata خاوي.
        </div>

        {/* ── Audience Targeting Studio: 🌍 international vs 🇲🇦 arabic ── */}
        <div className="space-y-3 rounded-2xl border border-white/10 bg-black/20 p-4">
          <div className="flex items-center gap-2">
            <Target className="h-4 w-4 text-[#ff2d78]" />
            <span className="text-sm font-black uppercase tracking-wider text-white">استهداف الجمهور</span>
            <span className="rounded-full bg-white/5 px-2.5 py-0.5 text-[10px] font-bold text-white/45">Audience Targeting Studio · {audUntargeted} كليب بلا استهداف</span>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {audPacks.map((p) => (
              <motion.div key={p.key} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
                className={`rounded-2xl bg-gradient-to-br ${p.uiAccent} p-[1px]`}>
                <div className="flex h-full flex-col gap-3 rounded-2xl bg-[#140d1e]/95 p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="text-3xl">{p.emoji}</span>
                      <div>
                        <div className="text-base font-black text-white">{p.name}</div>
                        <div className="text-[11px] uppercase tracking-wider text-white/40">{p.nameEn} · {p.language}</div>
                      </div>
                    </div>
                    <span className={`rounded-full border px-2.5 py-1 text-[10px] font-black ${p.chipColor}`}>{p.badge}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-white/55">{p.description}</p>
                  <div className="rounded-xl border border-white/10 bg-black/40 p-3">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-white/35">نمط العنوان</div>
                    <div className="text-sm font-bold text-white" dir={p.key === 'arabic' ? 'rtl' : 'ltr'}>“{p.sampleTitle}”</div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {p.topHashtags.map((h) => (
                      <span key={h} className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${p.chipColor}`}>{h}</span>
                    ))}
                    <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] text-white/45">+{p.hashtagCount - p.topHashtags.length} كثر · {p.hashtagCount} مجموع (داخل حد 60 ديال يوتوب)</span>
                  </div>
                  <div className="flex flex-col gap-1.5 text-[11px] text-white/60">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-white/35">أفضل أوقات النشر (توقيت المغرب)</div>
                    <div className="flex flex-wrap gap-1.5">
                      {p.slots.map((s) => (
                        <span key={s.label} className="flex items-center gap-1 rounded-lg bg-white/5 px-2 py-1">
                          <Clock className="h-3 w-3 text-[#ff2d78]" /> {s.label} — {s.reason}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-1">
                    <span className="text-[11px] text-white/45">مطبق حالياً على <b className="text-white">{p.applied}</b> كليب</span>
                    <button onClick={() => void applyAudienceAll(p.key)} disabled={audBulk !== null || clips.length === 0}
                      className={`flex items-center gap-1.5 rounded-lg bg-gradient-to-r ${p.buttonGradient} px-4 py-2 text-xs font-black uppercase tracking-wider text-white shadow-lg disabled:opacity-40`}>
                      {audBulk === p.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Target className="h-3.5 w-3.5" />}
                      طبق على الكليبات الجدد
                    </button>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
          <div className="text-[11px] text-white/35">
            💡 «الكليبات الجدد» = كل كليب مازال ما تنشرش (المنشورين كيبقاو كما هم). الاستهداف كيبدل العنوان + الهاشتاغات + الوصف على حساب الجمهور، والنشر والجدولة كيستعملو نفس الستايل أوتوماتيكياً.
          </div>
        </div>

        {clips.length === 0 ? (
          <NeonCard className="p-8 text-center text-sm text-white/40">مازال ماكاينش Shorts مولدين. عالج فيديو أولا.</NeonCard>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            {(clipFilter === 'all' ? clips : clips.filter((c) => c.status === clipFilter)).map((c) => (
              <motion.div key={c.id} layout initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }}>
                <NeonCard className="overflow-hidden">
                  <div className="relative aspect-[9/16] max-h-72 w-full bg-black">
                    <img src={`/api/files/${c.thumbPath.replace(/^.*storage\//, '').replace(/^\/+/, '')}`}
                      alt={c.title || 'Short thumbnail'} className="h-full w-full object-cover" />
                    <div className="absolute inset-x-0 bottom-0 flex justify-between bg-gradient-to-t from-black/80 to-transparent px-3 pb-2 pt-8">
                      <span className="text-xs font-bold text-white">{fmt(c.startSec)} → {fmt(c.endSec)}</span>
                      <ScoreRing score={c.score} />
                    </div>
                    {c.audience && (
                      <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-black text-white backdrop-blur">
                        {c.audience === 'international' ? '🌍 عالمي' : '🇲🇦 عربي'}
                      </span>
                    )}
                    <button
                      onClick={() => setPreviewClip(c)}
                      className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition hover:opacity-100">
                      <span className="flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm font-bold text-white backdrop-blur">
                        <Play className="h-4 w-4" /> عاين
                      </span>
                    </button>
                  </div>
                  <div className="space-y-2 p-4">
                    <div className="text-sm font-bold leading-snug text-white">{c.title || 'بلا عنوان'}</div>
                    <div className="flex flex-wrap gap-1">
                      {JSON.parse(c.hashtags || '[]').slice(0, 6).map((h: string) => (
                        <span key={h} className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-[#ff2d78]">{h}</span>
                      ))}
                    </div>
                    <button onClick={() => void boostClip(c.id)} disabled={boostingId === c.id}
                      className="flex w-full items-center justify-center gap-1 rounded-lg bg-[#2fe6c8]/15 px-2 py-1.5 text-xs font-bold text-[#3ef2d0] hover:bg-[#2fe6c8]/25 disabled:opacity-50">
                      {boostingId === c.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Rocket className="h-3.5 w-3.5" />}
                      🚀 Boost SEO (عنوان + هاشتاغات + وقت النشر)
                    </button>
                    <div className="flex items-center gap-1.5">
                      <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-white/35">الجمهور:</span>
                      {(['international', 'arabic'] as const).map((k) => {
                        const active = c.audience === k;
                        return (
                          <button key={k} onClick={() => void applyAudienceOne(c.id, k)} disabled={audClipId === c.id}
                            className={`flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-bold transition disabled:opacity-50 ${
                              active
                                ? k === 'international'
                                  ? 'border-sky-400/60 bg-sky-500/25 text-sky-200'
                                  : 'border-emerald-400/60 bg-emerald-500/25 text-emerald-200'
                                : 'border-white/10 bg-white/5 text-white/55 hover:bg-white/10'
                            }`}>
                            {audClipId === c.id ? <Loader2 className="h-3 w-3 animate-spin" /> : k === 'international' ? '🌍 عالمي' : '🇲🇦 عربي'}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex gap-2 pt-1">
                      <button onClick={() => setClipStatus(c.id, 'approved')}
                        className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-500/20 px-2 py-2 text-xs font-bold uppercase text-emerald-400 hover:bg-emerald-500/30">
                        <Check className="h-3.5 w-3.5" /> وافق
                      </button>
                      <button onClick={() => setClipStatus(c.id, 'rejected')}
                        className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-white/5 px-2 py-2 text-xs font-bold uppercase text-white/50 hover:bg-white/10">
                        <Ban className="h-3.5 w-3.5" /> رفض
                      </button>
                    </div>
                    <div className="flex justify-between text-[10px] uppercase tracking-wider text-white/40">
                      <span>{c.status}</span>
                      <span className="flex gap-2">
                        <a href={`/api/clips/${c.id}/crosspost`} target="_blank" className="flex items-center gap-1 text-[#3ef2d0] hover:text-white">
                          <Package className="h-3 w-3" /> Pack
                        </a>
                        <a href={`/api/clips/${c.id}/download`} className="flex items-center gap-1 text-[#b967ff] hover:text-white">
                          <Download className="h-3 w-3" /> MP4
                        </a>
                      </span>
                    </div>
                  </div>
                </NeonCard>
              </motion.div>
            ))}
          </div>
        )}

        {/* preview modal */}
        <AnimatePresence>
          {previewClip && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setPreviewClip(null)}>
              <motion.div initial={{ scale: 0.92 }} animate={{ scale: 1 }} onClick={(e) => e.stopPropagation()}
                className="w-full max-w-sm space-y-3 rounded-2xl border border-white/10 bg-[#171021] p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-white">عاين · {fmt(previewClip.startSec)} → {fmt(previewClip.endSec)}</span>
                  <button onClick={() => setPreviewClip(null)} className="text-white/50 hover:text-white"><X className="h-5 w-5" /></button>
                </div>
                <video src={`/api/files/${previewClip.path.replace(/^.*storage\//, '').replace(/^\/+/, '')}`}
                  controls autoPlay className="max-h-[60vh] w-full rounded-xl bg-black" />
                <div className="text-xs text-white/50">{previewClip.title}</div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  }

  function ExportSection() {
    return (
      <div className="space-y-6">
        <SectionTitle icon={Download} title="مركز التصدير" subtitle="حمّل الـ Shorts المصادق — 1080×1920، H.264 + AAC" />
        {approvedClips.length === 0 ? (
          <NeonCard className="p-8 text-center text-sm text-white/40">
            مازال ماكاينش مصادق. وافق Shorts فـ ستوديو Shorts و غادي يبانو هنا.
          </NeonCard>
        ) : (
          <NeonCard className="divide-y divide-white/5">
            {approvedClips.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-white">{c.title}</div>
                  <div className="text-xs text-white/40">
                    {c.video?.filename} · {fmt(c.startSec)} → {fmt(c.endSec)} · score {Math.round(c.score)}
                  </div>
                  <div className="mt-1 text-xs text-[#ff2d78]">{JSON.parse(c.hashtags || '[]').join(' ')}</div>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => setPreviewClip(c)}
                    className="flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-xs font-bold uppercase text-white/60 hover:text-white">
                    <Play className="h-3.5 w-3.5" /> شغّل
                  </button>
                  {c.youtubeId ? (
                    <a href={`https://www.youtube.com/shorts/${c.youtubeId}`} target="_blank" rel="noreferrer"
                      className="flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-4 py-2 text-xs font-bold uppercase tracking-wider text-emerald-400">
                      <Youtube className="h-3.5 w-3.5" /> منشور ✓
                    </a>
                  ) : (
                    <button onClick={() => void publishClip(c)} disabled={pubId === c.id}
                      className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#ff8c42] to-[#ff2d78] px-4 py-2 text-xs font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(255,45,120,0.35)] disabled:opacity-40">
                      {pubId === c.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Youtube className="h-3.5 w-3.5" />} انشر ف يوتوب
                    </button>
                  )}
                  <a href={`/api/clips/${c.id}/download`}
                    className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-4 py-2 text-xs font-bold uppercase tracking-wider text-white">
                    <Download className="h-3.5 w-3.5" /> حمّل MP4
                  </a>
                </div>
              </div>
            ))}
          </NeonCard>
        )}
        <p className="text-xs text-white/35">
          النشر كيتمن عبر YouTube Data API — ربط القناة ديالك من <span className="text-[#b967ff]">الإعدادات ← ربط قناة يوتوب</span>، ومن بعد انشر بالبوتون ولا فعّل النشر التلقائي.
        </p>
      </div>
    );
  }

  function HunterSection() {
    interface HuntRunT {
      id: string; sourceUrl: string; title: string; channel: string; views: number;
      durationSec: number; status: string; stage: string; message: string;
      videoId: string | null; approved: number; published: number; log: string;
      createdAt: string; updatedAt: string;
    }
    interface HunterSettingsT {
      hunterEnabled: boolean; hunterKeywords: string; hunterMinViews: number;
      hunterIntervalMin: number; hunterDownloadMinutes: number; hunterMaxShorts: number;
      hunterAutoPublish: boolean; hunterAudience: string; hunterKickChannels: string;
    }
    interface HuntCandT {
      id: string; url: string; title: string; channel: string; views: number; durationSec: number; source: string;
    }

    const [hset, setHset] = useState<HunterSettingsT | null>(null);
    const [runs, setRuns] = useState<HuntRunT[]>([]);
    const [activeVideo, setActiveVideo] = useState<{ status: string; jobStage: string; jobProgress: number; jobMessage: string } | null>(null);
    const [saving, setSaving] = useState(false);
    const [hunting, setHunting] = useState(false);
    const [previewing, setPreviewing] = useState(false);
    const [cands, setCands] = useState<HuntCandT[]>([]);
    const [openLog, setOpenLog] = useState<string | null>(null);
    const [loaded, setLoaded] = useState(false);

    const load = useCallback(async () => {
      const r = await fetch('/api/hunter');
      if (!r.ok) return;
      const d = await r.json() as { settings: HunterSettingsT; runs: HuntRunT[]; activeVideo: typeof activeVideo };
      if (!loaded && d.settings) setHset(d.settings);
      setLoaded(true);
      setRuns(d.runs ?? []);
      setActiveVideo(d.activeVideo ?? null);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => { void load(); }, [load]);
    // live poll of the active cycle while this page is open
    useEffect(() => {
      const t = setInterval(() => { void (async () => {
        const r = await fetch('/api/hunter');
        if (!r.ok) return;
        const d = await r.json() as { runs: HuntRunT[]; activeVideo: typeof activeVideo };
        setRuns(d.runs ?? []); setActiveVideo(d.activeVideo ?? null);
      })(); }, 3000);
      return () => clearInterval(t);
    }, []);

    const saveH = async (patch: Partial<HunterSettingsT>, silent = false) => {
      setSaving(true);
      try {
        const r = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
        if (!r.ok) throw new Error('فشل الحفظ');
        if (!silent) notify('إعدادات القنّاص تسجلو ✅');
      } catch (e) { notify((e as Error).message, 'err'); }
      finally { setSaving(false); }
    };

    const huntNow = async () => {
      setHunting(true);
      try {
        const r = await fetch('/api/hunter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'hunt-now' }) });
        const d = await safeJson(r);
        if (!r.ok) throw new Error(String(d.error ?? 'فشل دورة الصيد'));
        notify('🎯 دورة الصيد بدات — كيقلب على أحسن فيديو دابا…');
        await load();
      } catch (e) { notify((e as Error).message, 'err'); }
      finally { setHunting(false); }
    };

    const preview = async () => {
      setPreviewing(true);
      try {
        const r = await fetch('/api/hunter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'preview' }) });
        const d = await safeJson(r);
        if (!r.ok) throw new Error(String(d.error ?? 'فشل البحث'));
        const found = (d.candidates ?? []) as HuntCandT[];
        setCands(found);
        if (found.length === 0) notify('ماكاينش مرشحين جداد دابا — جرب بدل الكلمات المفتاحية ولا نقص الحد ديال المشاهدات', 'err');
      } catch (e) { notify((e as Error).message, 'err'); }
      finally { setPreviewing(false); }
    };

    const active = runs.find((x) => x.status === 'running' || x.status === 'processing') ?? null;
    const lastRun = runs[0] ?? null;
    const shown = active ?? lastRun; // sticky: never blink between status flips
    const isLive = !!active;
    // sticky activeVideo — keep the last known job info when the run flips
    const avRef = useRef<{ status: string; jobStage: string; jobProgress: number; jobMessage: string } | null>(null);
    if (activeVideo) avRef.current = activeVideo;
    const shownAv = isLive ? activeVideo : avRef.current;
    const statusBadge = (s: string) => {
      const map: Record<string, string> = {
        running: 'bg-sky-500/20 text-sky-300', processing: 'bg-amber-500/20 text-amber-300',
        completed: 'bg-emerald-500/20 text-emerald-300', failed: 'bg-red-500/20 text-red-300',
      };
      const label: Record<string, string> = { running: 'كيتحمل', processing: 'كيتعالج', completed: 'كمل ✅', failed: 'فشل' };
      return <span className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${map[s] ?? 'bg-white/10 text-white/50'}`}>{label[s] ?? s}</span>;
    };

    return (
      <div className="space-y-6">
        <SectionTitle icon={Crosshair} title="القنّاص الذكي"
          subtitle="يقلب على ستريمات وفيديوات GTA 6 لي جايبين مشاهدات بزاف · يحملهم · يقادهم Shorts · وينشرهم بوحدهم" />

        {/* engine controls */}
        <NeonCard className="flex flex-wrap items-center justify-between gap-3 p-5">
          <div>
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Crosshair className="h-4 w-4 text-[#ff2d78]" /> محرك الصيد التلقائي
              {hset && (
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${hset.hunterEnabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-white/50'}`}>
                  {hset.hunterEnabled ? 'شاعل · كل ' + hset.hunterIntervalMin + ' دقيقة' : 'واقف'}
                </span>
              )}
            </div>
            <div className="text-xs text-white/40">كيتشغل ف الخلفية حتى إلا هاد الصفحة مسدودة — بحث، تحميل أول دقايق، قصّ Shorts، استهداف الجمهور، ونشر/جدولة</div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={preview} disabled={previewing}
              className="flex items-center gap-1.5 rounded-lg border border-white/10 px-4 py-2 text-xs font-bold uppercase text-white/60 hover:text-white disabled:opacity-40">
              {previewing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BrainCircuit className="h-3.5 w-3.5" />}<span>شنو كاين فالسوق؟</span>
            </button>
            <button onClick={huntNow} disabled={hunting || !!active}
              className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#ff8c42] to-[#ff2d78] px-4 py-2 text-xs font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(255,45,120,0.35)] disabled:opacity-40">
              {hunting || active ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}<span>شغل دورة الصيد دابا</span>
            </button>
            <button
              onClick={() => { if (hset) { const nv = { hunterEnabled: !hset.hunterEnabled }; setHset({ ...hset, ...nv }); void saveH(nv, true); } }}
              className={`flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold uppercase tracking-wider ${hset?.hunterEnabled ? 'bg-emerald-500/25 text-emerald-400' : 'bg-white/5 text-white/50 hover:bg-white/10'}`}>
              <Crosshair className="h-3.5 w-3.5" /> {hset?.hunterEnabled ? 'شاعل' : 'واقف'}
            </button>
          </div>
        </NeonCard>

        {/* active / last cycle — sticky card (never blinks) */}
        {shown && (
          <NeonCard className={`space-y-2 p-5 ${isLive ? 'border-[#ff2d78]/40' : 'border-white/10'}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                {isLive ? (
                  <><Loader2 className="h-4 w-4 animate-spin text-[#ff2d78]" /> دورة خدامة — {shown.stage === 'search' ? 'كنقلب…' : shown.stage === 'download' ? 'كنحمل…' : shown.stage === 'pipeline' ? 'كنعالج…' : shown.stage === 'done' ? 'كملت ✅' : 'كننشر…'}</>
                ) : (
                  <><Crosshair className="h-4 w-4 text-white/40" /> آخر دورة صيد</>
                )}
              </div>
              {statusBadge(shown.status)}
            </div>
            <div className="text-xs text-white/55">{shown.message || `على: ${shown.title}`}</div>
            {shown.title && shown.status !== 'failed' && (
              <div className="text-[11px] text-white/40">🎬 {shown.title.slice(0, 80)} {shown.channel && `· ${shown.channel}`}</div>
            )}
            {shown.status === 'completed' && (
              <div className="text-[11px] text-emerald-400">✅ {shown.approved} Shorts مصادقين · {shown.published} تنشرو ف يوتوب</div>
            )}
            {shownAv && shownAv.jobProgress > 0 && isLive && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div className="h-full rounded-full bg-gradient-to-r from-[#b967ff] to-[#ff2d78] transition-all" style={{ width: `${Math.min(100, shownAv.jobProgress)}%` }} />
              </div>
            )}
            {shownAv && isLive && <div className="text-[11px] text-white/40">{shownAv.jobStage} · {shownAv.jobProgress}% · {shownAv.jobMessage}</div>}
            {!isLive && shownAv && shownAv.status === 'failed' && (
              <div className="text-[11px] text-red-400/80">☠️ {shownAv.jobMessage}</div>
            )}
          </NeonCard>
        )}

        {/* settings */}
        <NeonCard className="space-y-4 p-5">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Settings2 className="h-4 w-4 text-[#b967ff]" /> إعدادات الصيد
          </div>
          {hset && (
            <>
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                <label className="space-y-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white/45">الكلمات المفتاحية (بالفاصلة)</span>
                  <input value={hset.hunterKeywords} onChange={(e) => setHset({ ...hset, hunterKeywords: e.target.value })}
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-[#ff2d78]/60" />
                </label>
                <label className="space-y-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white/45">قنوات Kick (fallback — يوتوب كيبلوكي السحاب)</span>
                  <input value={hset.hunterKickChannels} onChange={(e) => setHset({ ...hset, hunterKickChannels: e.target.value })}
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-[#ff2d78]/60" />
                </label>
                <label className="space-y-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white/45">أقل عدد مشاهدات</span>
                  <input type="number" min={1000} step={1000} value={hset.hunterMinViews}
                    onChange={(e) => setHset({ ...hset, hunterMinViews: Number(e.target.value) })}
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-[#ff2d78]/60" />
                </label>
                <label className="space-y-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white/45">دورة كل (دقايق)</span>
                  <input type="number" min={15} step={5} value={hset.hunterIntervalMin}
                    onChange={(e) => setHset({ ...hset, hunterIntervalMin: Number(e.target.value) })}
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-[#ff2d78]/60" />
                </label>
                <label className="space-y-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white/45">أول شحال من دقيقة كيحمل</span>
                  <input type="number" min={2} max={30} value={hset.hunterDownloadMinutes}
                    onChange={(e) => setHset({ ...hset, hunterDownloadMinutes: Number(e.target.value) })}
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-[#ff2d78]/60" />
                </label>
                <label className="space-y-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white/45">شحال من Short فكل دورة</span>
                  <input type="number" min={1} max={10} value={hset.hunterMaxShorts}
                    onChange={(e) => setHset({ ...hset, hunterMaxShorts: Number(e.target.value) })}
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-[#ff2d78]/60" />
                </label>
                <label className="space-y-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white/45">استهداف الجمهور</span>
                  <select value={hset.hunterAudience} onChange={(e) => setHset({ ...hset, hunterAudience: e.target.value })}
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-[#ff2d78]/60">
                    <option value="arabic">🇲🇦 عربي / دارجة</option>
                    <option value="international">🌍 عالمي / English</option>
                    <option value="mixed">🔀 مخلوط (كليبة عربي، كليبة عالمي)</option>
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  onClick={() => { const nv = { hunterAutoPublish: !hset.hunterAutoPublish }; setHset({ ...hset, ...nv }); void saveH(nv, true); }}
                  className={`flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold uppercase tracking-wider ${hset.hunterAutoPublish ? 'bg-emerald-500/25 text-emerald-400' : 'bg-white/5 text-white/50 hover:bg-white/10'}`}>
                  <Youtube className="h-3.5 w-3.5" /> النشر الفوري: {hset.hunterAutoPublish ? 'شاعل' : 'واقف (جدولة ف الأوقات الذهبية)'}
                </button>
                <button onClick={() => void saveH(hset)} disabled={saving}
                  className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-5 py-2 text-xs font-bold uppercase tracking-wider text-white disabled:opacity-40">
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} حفظ الإعدادات
                </button>
              </div>
            </>
          )}
        </NeonCard>

        {/* market preview */}
        {cands.length > 0 && (
          <NeonCard className="p-5">
            <div className="mb-3 flex items-center gap-2 text-sm font-bold text-white">
              <BrainCircuit className="h-4 w-4 text-[#ff2d78]" /> شنو كاين فالسوق دابا ({cands.length} مرشح جديد)
            </div>
            <div className="space-y-2">
              {cands.slice(0, 8).map((c) => (
                <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/5 bg-black/30 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <a href={c.url} target="_blank" rel="noreferrer" className="truncate text-xs font-bold text-white hover:text-[#3ef2d0]">{c.title || c.id}</a>
                    <div className="text-[11px] text-white/40">{c.channel}</div>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-white/60">
                    {c.source === 'kick' && <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-bold text-emerald-400">⚡ Kick</span>}
                    {c.source !== 'kick' && <span className="rounded bg-[#ff2d78]/15 px-2 py-0.5 font-bold text-[#ff2d78]">{(c.views / 1000).toFixed(0)}K مشاهدة</span>}
                    <span className="text-white/35">{Math.round(c.durationSec / 60)} دقيقة</span>
                  </div>
                </div>
              ))}
            </div>
          </NeonCard>
        )}

        {/* runs history */}
        <NeonCard className="p-5">
          <div className="mb-3 flex items-center gap-2 text-sm font-bold text-white">
            <Activity className="h-4 w-4 text-[#b967ff]" /> سجل الصيد ({runs.length})
          </div>
          {runs.length === 0 ? (
            <div className="py-4 text-center text-sm text-white/40">مازال ماكاينش دورات — شغل أول دورة دابا 🎯</div>
          ) : (
            <div className="space-y-2">
              {runs.map((r) => {
                const logLines: { ts: string; msg: string }[] = (() => { try { return JSON.parse(r.log || '[]'); } catch { return []; } })();
                return (
                  <div key={r.id} className="rounded-lg border border-white/5 bg-black/30 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <a href={r.sourceUrl || '#'} target="_blank" rel="noreferrer" className="truncate text-xs font-bold text-white hover:text-[#3ef2d0]">{r.title || 'دورة بلا نتيجة'}</a>
                        <div className="text-[11px] text-white/40">
                          {r.channel} · {(r.views / 1000).toFixed(0)}K مشاهدة · {new Date(r.createdAt).toLocaleString('fr-MA')}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {statusBadge(r.status)}
                        {r.approved > 0 && <span className="rounded bg-[#b967ff]/15 px-2 py-0.5 text-[10px] font-bold text-[#b967ff]">{r.approved} Shorts</span>}
                        {r.published > 0 && <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-400">{r.published} منشورين</span>}
                        <button onClick={() => setOpenLog(openLog === r.id ? null : r.id)}
                          className="rounded bg-white/5 px-2 py-1 text-[10px] font-bold text-white/50 hover:text-white">التفاصيل</button>
                      </div>
                    </div>
                    {openLog === r.id && (
                      <div className="mt-2 max-h-40 space-y-1 overflow-y-auto rounded bg-black/50 p-2 font-mono text-[10px] leading-relaxed" dir="auto">
                        {logLines.map((l, i) => (
                          <div key={i} className="text-white/55"><span className="text-white/25">[{new Date(l.ts).toLocaleTimeString('fr-MA')}]</span> {l.msg}</div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </NeonCard>

        <p className="text-xs text-white/35">
          القنّاص كيستعمل yt-dlp للبحث (بلا API key) + نفس نظام الاستيراد والمعالجة ديال الستوديو، و كيحترم حماية النشر المكرر والاستهداف ديال الجمهور. غير المادة اللي كتسمح بيها النشر — راجع تراخيص المصادر قبل النشر الفوري.
        </p>
      </div>
    );
  }

  function ScheduleSection() {
    interface QueueItem {
      id: string; title: string; video: string; startSec: number;
      status: string; scheduledAt: string; due: boolean; thumbPath: string;
    }
    const [queue, setQueue] = useState<QueueItem[]>([]);
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    const [busyId, setBusyId] = useState<string | null>(null);
    const [ticking, setTicking] = useState(false);
    const [autoOn, setAutoOn] = useState(false);
    const [logs, setLogs] = useState<{ msg: string; ok: boolean }[]>([]);
    const [loaded, setLoaded] = useState(false);

    const log = (msg: string, ok = true) => setLogs((l) => [...l.slice(-40), { msg, ok }]);

    const loadQueue = useCallback(async () => {
      const r = await fetch('/api/scheduler');
      if (!r.ok) return;
      const d = await r.json() as { queue: QueueItem[] };
      setQueue(d.queue);
    }, []);

    useEffect(() => {
      void loadQueue().then(() => setLoaded(true));
    }, [loadQueue]);

    // isolated engine: tick every 30s — only while this page is open AND auto is on
    useEffect(() => {
      if (!autoOn) return;
      const tick = async () => {
        const r = await fetch('/api/scheduler', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'tick' }),
        });
        const d = await r.json() as { processed?: number; results?: { title: string; ok: boolean; url?: string; error?: string }[]; error?: string };
        if (!r.ok) { log(d.error || 'فشل tick', false); return; }
        if (d.results && d.results.length > 0) {
          for (const res of d.results) {
            log(res.ok ? `تنشر أوتوماتيك ✅ ${res.url ?? ''}` : `فشل نشر «${res.title}»: ${res.error ?? ''}`, res.ok);
          }
          void loadVideos(); void loadClips();
        }
        await loadQueue();
      };
      void tick();
      const t = setInterval(() => void tick(), 30_000);
      return () => clearInterval(t);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoOn, loadQueue]);

    const schedule = async (c: ClipT) => {
      const at = drafts[c.id];
      if (!at) { notify('اختار الوقت الأول', 'err'); return; }
      setBusyId(c.id);
      try {
        const r = await fetch('/api/scheduler', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'schedule', clipId: c.id, at: new Date(at).toISOString() }),
        });
        const d = await r.json() as { error?: string };
        if (!r.ok) throw new Error(d.error || 'فشل الجدولة');
        notify(`تجدول «${c.title}» ✅ — غا يتنشر بوحدو ف الوقت المحدد`);
        await loadQueue();
      } catch (e) { notify((e as Error).message, 'err'); }
      finally { setBusyId(null); }
    };

    const cancel = async (id: string) => {
      try {
        await fetch('/api/scheduler', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel', clipId: id }),
        });
        await loadQueue();
        notify('تلغات الجدولة');
      } catch (e) { notify((e as Error).message, 'err'); }
    };

    const runNow = async () => {
      setTicking(true);
      try {
        const r = await fetch('/api/scheduler', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'tick' }),
        });
        const d = await r.json() as { processed?: number; results?: { title: string; ok: boolean; url?: string; error?: string }[]; error?: string };
        if (!r.ok) throw new Error(d.error || 'فشل tick');
        if ((d.processed ?? 0) === 0) log('ماكاين والو مستحق دابا');
        for (const res of d.results ?? []) {
          log(res.ok ? `تنشر ✅ ${res.url ?? ''}` : `فشل «${res.title}»: ${res.error ?? ''}`, res.ok);
        }
        if ((d.processed ?? 0) > 0) { void loadVideos(); void loadClips(); }
        await loadQueue();
      } catch (e) { notify((e as Error).message, 'err'); }
      finally { setTicking(false); }
    };

    const schedulable = approvedClips.filter((c) => !c.youtubeId && !queue.some((q) => q.id === c.id));

    return (
      <div className="space-y-6">
        <SectionTitle icon={Clock} title="جدولة النشر · تجريبية"
          subtitle="صفحة معزولة للتجربة — المجدول كيخدم غير منين هاد الصفحة محلولة" />

        {/* engine controls */}
        <NeonCard className="flex flex-wrap items-center justify-between gap-3 p-5">
          <div>
            <div className="text-sm font-bold text-white">محرك الجدولة</div>
            <div className="text-xs text-white/40">منين يكون شاعل: كل 30 ثانية كيحقل على المقاطع لي وصل وقتهم و كينشرهم بوحدو</div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={runNow} disabled={ticking}
              className="flex items-center gap-1.5 rounded-lg border border-white/10 px-4 py-2 text-xs font-bold uppercase text-white/60 hover:text-white disabled:opacity-40">
              {ticking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />} شغل دابا
            </button>
            <button onClick={() => setAutoOn((v) => !v)}
              className={`flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold uppercase tracking-wider ${autoOn ? 'bg-emerald-500/25 text-emerald-400' : 'bg-white/5 text-white/50 hover:bg-white/10'}`}>
              <Clock className="h-3.5 w-3.5" /> {autoOn ? 'شاعل · تلقائي كل 30s' : 'واقف'}
            </button>
          </div>
        </NeonCard>

        {/* scheduled queue */}
        <NeonCard className="p-5">
          <div className="mb-3 flex items-center gap-2 text-sm font-bold text-white">
            <Clock className="h-4 w-4 text-[#ff2d78]" /> قائمة الانتظار ({queue.length})
          </div>
          {!loaded ? (
            <div className="py-4 text-center text-sm text-white/40"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></div>
          ) : queue.length === 0 ? (
            <div className="py-4 text-center text-sm text-white/40">مازال ماكاينش مقاطع مجدولة — جدول شي واحد من التحت 👇</div>
          ) : (
            <div className="divide-y divide-white/5">
              {queue.map((q) => (
                <div key={q.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-white">{q.title || 'بلا عنوان'}</div>
                    <div className="text-xs text-white/40">{q.video} · {fmt(q.startSec)}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`rounded-lg px-3 py-1.5 text-xs font-bold ${q.due ? 'bg-yellow-500/20 text-yellow-400' : 'bg-white/5 text-white/60'}`} dir="ltr">
                      {new Date(q.scheduledAt).toLocaleString('fr-MA', { dateStyle: 'short', timeStyle: 'short' })} {q.due && '· مستحق!'}
                    </span>
                    <button onClick={() => void cancel(q.id)}
                      className="rounded-lg bg-red-500/15 px-3 py-2 text-xs font-bold text-red-400 hover:bg-red-500/25">
                      ألغِ
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </NeonCard>

        {/* pick a clip to schedule */}
        <NeonCard className="p-5">
          <div className="mb-3 text-sm font-bold text-white">جدول مقطع مصادق عليه ({schedulable.length})</div>
          {schedulable.length === 0 ? (
            <div className="py-3 text-center text-sm text-white/40">
              ماكاينش مقاطع جددين — وافق Shorts فـ ستوديو، ولا كاع جدولين ولا منشرين.
            </div>
          ) : (
            <div className="space-y-3">
              {schedulable.map((c) => (
                <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/5 bg-black/20 p-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-white">{c.title || 'بلا عنوان'}</div>
                    <div className="text-xs text-white/40">{c.video?.filename} · {fmt(c.startSec)} → {fmt(c.endSec)}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input type="datetime-local" value={drafts[c.id] ?? ''}
                      onChange={(e) => setDrafts((d) => ({ ...d, [c.id]: e.target.value }))}
                      className="rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-xs text-white focus:border-[#b967ff] focus:outline-none"
                      style={{ colorScheme: 'dark' }} dir="ltr" />
                    <button onClick={() => void schedule(c)} disabled={busyId === c.id || !drafts[c.id]}
                      className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-4 py-2 text-xs font-bold uppercase tracking-wider text-white disabled:opacity-40">
                      {busyId === c.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clock className="h-3.5 w-3.5" />} جدول
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </NeonCard>

        {/* activity log */}
        {logs.length > 0 && (
          <NeonCard className="p-5">
            <div className="mb-2 text-sm font-bold text-white">سجل النشاط</div>
            <div className="space-y-1 font-mono text-[11px]" dir="rtl">
              {logs.map((l, i) => (
                <div key={i} className={l.ok ? 'text-emerald-400' : 'text-red-400'}>› {l.msg}</div>
              ))}
            </div>
          </NeonCard>
        )}

        <p className="text-xs text-white/35">
          ⚗️ هادي ميزة تجريبية معزولة: الجدولة كتسجل ف الداتابيز، و النشر كيتم غير منين هاد الصفحة محلولة (ولا منين تضغط «شغل دابا»).
          حيت السيرفر ديال التجربة ما عندوش خدمة خلفية دائمة. من من بعد نقدرو نخليوها تخدم بلا ما تكون الصفحة محلولة.
        </p>
      </div>
    );
  }

  function YouTubeImportSection() {
    const downloadActive = ytJobStatus?.status === 'running';
    const pipelinePhase = ytJobStatus?.stage === 'handoff' && ytJobStatus?.status === 'completed';
    const importDone = ytJobStatus?.status === 'completed';
    const importFailed = ytJobStatus?.status === 'failed';
    const dlPct = ytJobStatus?.progress ?? 0;
    const importedVideo = videos.find((v) => v.id === ytJob?.videoId);
    return (
      <div className="space-y-6">
        <SectionTitle icon={Youtube} title="استيراد YouTube و Kick" subtitle="كولّي رابط ديال فيديو ولا VOD ولا كليب — كيتسحب و كيعالج بوحدو" />

        <NeonCard className="p-6">
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              type="url" value={ytUrl}
              onChange={(e) => setYtUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void analyzeYouTube(); }}
              placeholder="YouTube: watch?v=… · youtu.be/… · /live/…  |  Kick: kick.com/user/videos/… · /clips/…"
              className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-sm text-white placeholder:text-white/30 focus:border-[#b967ff] focus:outline-none"
            />
            <button
              onClick={analyzeYouTube} disabled={ytAnalyzing || !ytUrl.trim()}
              className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-6 py-3 text-sm font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(255,45,120,0.35)] transition hover:opacity-90 disabled:opacity-40"
            >
              {ytAnalyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Youtube className="h-4 w-4" />}
              حلّل و جيب
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-white/35">
            <span>الملفات المدعومة: YouTube watch?v= · youtu.be · /shorts/ · /embed/  |  Kick VOD · Kick clips · Kick لايف حي ⏺</span>
            <span>اللايف كيتسجل من دابا للمدة لي تختار، من بعد كيعالج بوحدو</span>
            <span>جيب غير المحتوى اللي كتملكو ولا المرخص ليك</span>
          </div>
        </NeonCard>

        {ytError && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4">
            <div className="flex items-start gap-2 text-sm text-red-300">
              <X className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-bold">مشكل فالاستيراد</div>
                <div className="mt-1 leading-relaxed">{ytError}</div>
              </div>
            </div>
          </div>
        )}

        <NeonCard className="p-6">
          <h3 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80">
            <Download className="h-4 w-4 text-[#ff8c42]" /> كيفاش تجيب فيديو من يوتوب — الطريقة المضمونة
          </h3>
          <p className="mb-3 text-xs leading-relaxed text-white/50">
            YouTube كيحجب التحميل من السيرفرات السحابية (PO Token) — حتى بالـ cookies. الحل: تحمّل الفيديو
            فالجهاز ديالك بـ yt-dlp، ومن بعد رفعه هنا من «جيب فيديوهات» — الرفع خدّام بأي حجم.
          </p>
          <ol className="mb-4 space-y-2 text-xs leading-relaxed text-white/60">
            <li><span className="font-bold text-[#b967ff]">1.</span> ركّب yt-dlp: <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-white/70">pip install -U yt-dlp</code> (خاصك Python)</li>
            <li><span className="font-bold text-[#b967ff]">2.</span> حمّل الفيديو بهاد الأمر (كوبي ولا كتب الرابط ديالك بلاصة الرابط المثال):</li>
          </ol>
          <div className="flex flex-col gap-2 sm:flex-row">
            <code className="min-w-0 flex-1 overflow-x-auto rounded-xl border border-[#ff8c42]/40 bg-black/50 px-4 py-3 font-mono text-xs text-[#ff8c42]" dir="ltr">
              yt-dlp -f &quot;bv*[height&lt;=1080]+ba/b&quot; --merge-output-format mp4 -o &quot;%(title)s.%(ext)s&quot; &quot;https://www.youtube.com/watch?v=VIDEO_ID&quot;
            </code>
            <button
              onClick={() => { void navigator.clipboard?.writeText(`yt-dlp -f "bv*[height<=1080]+ba/b" --merge-output-format mp4 -o "%(title)s.%(ext)s" "${ytUrl || 'https://www.youtube.com/watch?v=VIDEO_ID'}"`); notify('الأمر تنسخ ✅ بدل VIDEO_ID بالرابط ديالك'); }}
              className="shrink-0 rounded-xl border border-[#ff8c42]/50 px-4 py-2 text-xs font-bold uppercase tracking-wider text-[#ff8c42]">
              نسخ الأمر
            </button>
          </div>
          <p className="mt-3 text-xs text-white/40">
            💡 إلا كان الفيديو ديالك مسجل مباشر (live replay)، نفس الأمر كيخدم. ومن بعد التحميل:
            «جيب فيديوهات» ← كبّط الملف ← حلّل ← Shorts جاهزين للنشر.
          </p>
        </NeonCard>

        {/* ── GTA 6 LIVE RECORDER PLANNER (portal to <body> so it escapes
            framer-motion stacking contexts) ── */}
        {portalReady && createPortal(
          <AnimatePresence>
          {liveModal && ytMeta?.kind === 'live' && (
            <motion.div
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="fixed inset-0 z-[90] flex items-center justify-center overflow-y-auto bg-black/85 p-4 backdrop-blur-md"
              onClick={() => setLiveModal(false)}
            >
              <motion.div
                initial={{ scale: 0.9, y: 24 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.92, y: 16 }}
                transition={{ type: 'spring', stiffness: 260, damping: 22 }}
                className="relative my-auto w-full max-w-md overflow-hidden rounded-3xl border border-[#ff2d78]/50 bg-gradient-to-b from-[#1a0b2e] via-[#2a1245] to-[#12041f] shadow-[0_0_80px_-15px_rgba(255,45,120,0.55)]"
                onClick={(e) => e.stopPropagation()}
              >
                {/* sunset strip + stickers */}
                <div className="relative h-24 bg-gradient-to-r from-[#b967ff] via-[#ff2d78] to-[#ff8c42]">
                  <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_120%,rgba(255,200,100,0.45),transparent_55%)]" />
                  <span className="absolute left-3 top-2 text-2xl drop-shadow-lg">🌴</span>
                  <span className="absolute right-24 top-3 animate-pulse text-xl">✨</span>
                  <span className="absolute right-10 bottom-2 text-lg">⭐</span>
                  <span className="absolute right-40 bottom-1 text-sm opacity-80">🔥</span>
                  {/* VI badge */}
                  <div className="absolute -bottom-6 right-6 flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-white/60 bg-black/70 shadow-xl">
                    <span className="bg-gradient-to-b from-[#ff8c42] to-[#ff2d78] bg-clip-text text-2xl font-black italic text-transparent">VI</span>
                  </div>
                  <div className="absolute bottom-3 left-4">
                    <div className="text-[10px] font-bold uppercase tracking-[0.25em] text-white/90">GTA 6 Vibes Studio</div>
                    <div className="text-lg font-black leading-tight text-white drop-shadow-md">🎙️ تخطيط تسجيل البث الحي</div>
                  </div>
                </div>

                <div className="space-y-4 p-6 pt-8">
                  {/* stream info */}
                  <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-black/40 p-3">
                    {ytMeta.thumbnail && (
                      <img src={ytMeta.thumbnail} alt="" className="h-12 w-20 rounded-lg border border-white/10 object-cover" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-bold text-white">{ytMeta.title}</div>
                      <div className="flex items-center gap-1.5 text-xs text-[#ff2d78]">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
                        {ytMeta.channel} · بث مباشر حي
                      </div>
                    </div>
                  </div>

                  {/* per-part duration */}
                  <div>
                    <div className="mb-2 text-xs font-bold uppercase tracking-wider text-white/70">⏱ مدة كل جزء</div>
                    <div className="flex flex-wrap gap-2">
                      {[1, 5, 10, 15, 30, 60].map((m) => (
                        <button key={m} onClick={() => setLiveMinutes(m)}
                          className={`rounded-xl px-3 py-2 text-xs font-bold transition ${liveMinutes === m ? 'bg-gradient-to-r from-[#b967ff] to-[#ff2d78] text-white shadow-lg shadow-[#ff2d78]/30' : 'bg-white/5 text-white/55 hover:bg-white/10'}`}>
                          {m === 1 ? '⚡ 1 دق تجريبي' : `${m} دق`}
                        </button>
                      ))}
                      <span className="flex items-center gap-1 rounded-xl border border-[#ff8c42]/40 bg-black/40 px-2 py-1">
                        <input type="number" min={1} max={120} value={liveMinutes}
                          onChange={(e) => setLiveMinutes(Math.max(1, Math.min(120, Number(e.target.value) || 1)))}
                          className="w-12 bg-transparent text-center text-sm font-bold text-[#ff8c42] outline-none" dir="ltr" />
                        <span className="text-[10px] text-white/45">دق</span>
                      </span>
                    </div>
                  </div>

                  {/* parts count */}
                  <div>
                    <div className="mb-2 text-xs font-bold uppercase tracking-wider text-white/70">🎞 عدد الأجزاء (كل جزء بنفس المدة)</div>
                    <div className="flex flex-wrap gap-2">
                      {[1, 2, 3, 4, 6].map((p) => (
                        <button key={p} onClick={() => setLiveParts(p)}
                          className={`rounded-xl px-4 py-2 text-xs font-bold transition ${liveParts === p ? 'bg-gradient-to-r from-[#ff8c42] to-[#ff2d78] text-white shadow-lg shadow-[#ff8c42]/30' : 'bg-white/5 text-white/55 hover:bg-white/10'}`}>
                          {p === 1 ? 'جزء واحد' : `${p} أجزاء`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* summary */}
                  <div className="rounded-2xl border border-[#b967ff]/40 bg-gradient-to-l from-[#b967ff]/15 to-transparent p-4">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-white/60">المجموع</span>
                      <span className="font-black text-white">{liveMinutes * liveParts} دقيقة تسجيل</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-sm">
                      <span className="text-white/60">الحجم التقريبي</span>
                      <span className="font-bold text-[#f9a8d4]">≈ {((liveMinutes * liveParts * 50) / 1024).toFixed(1)} GB على القرص</span>
                    </div>
                    <div className="mt-2 text-[11px] leading-relaxed text-white/45">
                      ✨ كل جزء كيتسجل بوحدو، وكيتحلل فـ AI ويتقص لـ Shorts جاهزين للنشر — واحد مور الآخر.
                    </div>
                  </div>

                  {/* actions */}
                  <div className="flex gap-3 pt-1">
                    <button onClick={() => setLiveModal(false)}
                      className="flex-1 rounded-xl border border-white/15 bg-white/5 py-3 text-sm font-bold text-white/60 transition hover:bg-white/10">
                      إلغاء
                    </button>
                    <button
                      onClick={() => { setLiveModal(false); void importYouTube(); }}
                      disabled={ytImporting || downloadActive}
                      className="flex-1 rounded-xl bg-gradient-to-r from-[#ff8c42] to-[#ff2d78] py-3 text-sm font-black uppercase tracking-wider text-white shadow-[0_0_28px_rgba(255,45,120,0.5)] transition hover:opacity-90 disabled:opacity-40">
                      {ytImporting ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : '🎬 بدا التسجيل'}
                    </button>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}
          </AnimatePresence>,
          document.body
        )}

        {ytMeta && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
            <NeonCard className="p-0">
              <div className="flex flex-col gap-4 p-6 sm:flex-row">
                <img src={ytMeta.thumbnail} alt={ytMeta.title} className="h-40 w-64 shrink-0 rounded-xl border border-white/10 object-cover" />
                <div className="min-w-0 flex-1">
                  <div className="text-lg font-bold leading-snug text-white">{ytMeta.title}</div>
                  <div className="mt-1 text-sm text-[#ff2d78]">{ytMeta.channel}</div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-white/45">
                    <span>{ytMeta.durationSec ? fmt(ytMeta.durationSec) : 'المدة: مجهولة (IP محجوب)'}</span>
                    <span>المصدر: {ytMeta.kind === 'live_replay' ? 'إعادة بثّ مباشر' : ytMeta.kind}</span>
                    {ytMeta.license && <span>الرخصة: {ytMeta.license}</span>}
                    <span>التوفر: {ytMeta.availability}</span>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {ytMeta.downloadable ? (
                      ytMeta.kind === 'live' ? (
                        <span className="rounded-full bg-orange-500/20 px-3 py-1 text-[11px] font-bold uppercase text-orange-400">● بث مباشر حي — كنسجل من دابا</span>
                      ) : (
                        <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-[11px] font-bold uppercase text-emerald-400">عمومي — يمكن جيبو</span>
                      )
                    ) : ytMeta.needsCookies ? (
                      <span className="rounded-full bg-yellow-500/15 px-3 py-1 text-[11px] font-bold uppercase text-yellow-400">التوفر مايمكنش يتأكد من هاد السيرفر</span>
                    ) : (
                      <span className="rounded-full bg-red-500/15 px-3 py-1 text-[11px] font-bold uppercase text-red-400">مامسوحش بجيبه</span>
                    )}
                    {!ytMeta.downloadable && ytMeta.blockedReason && (
                      <span className="text-[11px] text-white/45">{ytMeta.blockedReason}</span>
                    )}
                  </div>
                  {ytMeta.kind === 'live' && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span className="rounded-lg border border-[#ff2d78]/40 bg-[#ff2d78]/10 px-3 py-1.5 text-xs font-bold text-[#f9a8d4]">
                        ⏱ {liveMinutes} دق × 🎞 {liveParts} جزء = {liveMinutes * liveParts} دق تسجيل
                      </span>
                      <button onClick={() => setLiveModal(true)}
                        className="rounded-lg bg-white/5 px-3 py-1.5 text-xs font-bold text-white/60 transition hover:bg-white/10">
                        ✨ بدّل الخطة
                      </button>
                    </div>
                  )}
                  <button
                    onClick={importYouTube}
                    disabled={ytImporting || downloadActive || (!ytMeta.downloadable && !ytMeta.needsCookies)}
                    className="mt-4 flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#ff8c42] to-[#ff2d78] px-5 py-2.5 text-sm font-bold uppercase tracking-wider text-white transition hover:opacity-90 disabled:opacity-40"
                  >
                    {ytImporting || downloadActive ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                    {ytMeta.kind === 'live' ? 'سجل البث و جيبو' : 'جيبو للستوديو'}
                  </button>
                </div>
              </div>

              {(ytJob || downloadActive || importDone || importFailed) && (
                <div className="border-t border-white/5 bg-black/20 p-6">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-bold uppercase tracking-wider text-white/70">
                      {pipelinePhase || importDone ? 'الاستيراد كمل — معالجة AI خدامة' : importFailed ? 'فشل الاستيراد' : 'تقدم التحميل'}
                    </span>
                    <span className="text-white/50">{pipelinePhase || importDone ? 'handoff' : importFailed ? 'error' : `${dlPct}%`}</span>
                  </div>
                  <div className="h-3 w-full overflow-hidden rounded-full bg-white/5">
                    <motion.div
                      className={`h-full rounded-full ${importFailed ? 'bg-red-500' : 'bg-gradient-to-r from-[#b967ff] via-[#ff2d78] to-[#ff8c42] shadow-[0_0_12px_rgba(255,45,120,0.5)]'}`}
                      animate={{ width: `${pipelinePhase || importDone ? 100 : importFailed ? 100 : Math.max(dlPct, 2)}%` }}
                      transition={{ duration: 0.5 }}
                    />
                  </div>
                  <div className="mt-2 min-h-5 text-xs text-white/55">{ytJobStatus?.message ?? 'كنستنى الحالة…'}</div>
                  {importFailed && ytJobStatus?.error && (
                    <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-red-300">
                      {ytJobStatus.error}
                    </div>
                  )}
                  {(pipelinePhase || importDone) && (
                    <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                      <span className="flex items-center gap-1.5 text-emerald-400">
                        <Check className="h-4 w-4" /> تسجل فالمساحة{importedVideo ? ` (${importedVideo.sizeMb} MB)` : ''}
                      </span>
                      <button onClick={() => { setDetail(null); loadDetail(ytJob!.videoId).then(() => setSection('analysis')); }}
                        className="font-bold uppercase tracking-wider text-[#b967ff] hover:text-white">
                        تبّع تحليل AI →
                      </button>
                      <button onClick={() => setSection('studio')}
                        className="font-bold uppercase tracking-wider text-[#ff2d78] hover:text-white">
                        حل ستوديو Shorts →
                      </button>
                    </div>
                  )}
                  {(() => { const dlLog = parseStages(ytJobStatus?.stagesLog); return dlLog.length > 0 ? (
                    <details className="mt-3">
                      <summary className="cursor-pointer text-[11px] uppercase tracking-wider text-white/35">سجل التحميل</summary>
                      <div className="mt-2 max-h-40 overflow-y-auto rounded-lg bg-black/40 p-3 font-mono text-[10px] leading-relaxed text-white/50">
                        {dlLog.map((s, i) => (
                          <div key={i} className="truncate">{s.message}</div>
                        ))}
                      </div>
                    </details>
                  ) : null; })()}
                </div>
              )}
            </NeonCard>
          </motion.div>
        )}

        <NeonCard className="p-6">
          <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white/80">كيفاش خدام هاد الخاصية و حدودها</h3>
          <ul className="space-y-2 text-sm leading-relaxed text-white/55">
            <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> المعلومات كتجي من oEmbed API الرسمي؛ التوفر كيتفحص بـ yt-dlp قبل أي تحميل.</li>
            <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> الخاص، الممول، ديال العضوات، DRM و البثوث المباشرة دابا كيرفضو — عمرو كنحيدو المصادقة ولا DRM ولا Paywall.</li>
            <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> الفيديوهات كيتحملو فالديسك بالقطع (.part)، فالذاكرة كتبقى ثابتة و التحميل المنقطع كيكمل من حيث وقف.</li>
            <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> من بعد الاستيراد الناجح، معالجة AI كتبدا تلقائياً؛ النتائج كينتظرو موافقتك فـ ستوديو Shorts.</li>
            <li className="flex gap-2"><Ban className="mt-0.5 h-4 w-4 shrink-0 text-red-400" /> IP ديال السيرفرات السحابية غالباً كيتحجب من يوتيوب. فالحالة هادي حط <span className="font-mono text-white/50">YOUTUBE_COOKIES_FILE</span> (الجلسة ديالك، غير للمحتوى ديالك) ولا استعمل الرفع المحلي — رسالة الخطأ كترشدك.</li>
          </ul>
        </NeonCard>
      </div>
    );
  }

  function StorageSection() {
    const d = storageData;
    const statusBadge = (v: StorageVideoT) => {
      const map: Record<string, [string, string]> = {
        none: ['مازال محلي', 'bg-white/10 text-white/60'],
        pending: ['فالطابور', 'bg-yellow-500/15 text-yellow-400'],
        uploading: ['كنيرفع…', 'bg-blue-500/15 text-blue-400'],
        uploaded: ['محفوظ خارجياً', 'bg-emerald-500/15 text-emerald-400'],
        failed: ['فشل', 'bg-red-500/15 text-red-400'],
      };
      const [label, cls] = map[v.storageStatus] ?? map.none;
      return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${cls}`}>{label}</span>;
    };
    return (
      <div className="space-y-6">
        <SectionTitle icon={Cloud} title="التخزين السحابي" subtitle="Filebase S3 — تخزين خارجي دائم، والديسك المحلي غير للمعالجة النشيطة" />

        {!d ? (
          <NeonCard className="p-8"><Loader2 className="h-6 w-6 animate-spin text-white/40" /></NeonCard>
        ) : (
          <>
            {/* connection / config */}
            <NeonCard className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  {d.configured ? (
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15"><Check className="h-5 w-5 text-emerald-400" /></span>
                  ) : (
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-500/15"><X className="h-5 w-5 text-red-400" /></span>
                  )}
                  <div>
                    <div className="text-sm font-bold text-white">
                      {d.configured ? `متصل — ${d.provider === 'filebase' ? 'Filebase' : 'Cloudflare R2'}` : 'ماشي مربوط'}
                    </div>
                    <div className="text-xs text-white/45">
                      {d.configured ? `${d.bucket} · ${d.endpoint}` : 'كلمات سر ناقصة — حط FILEBASE_ACCESS_KEY, FILEBASE_SECRET_KEY, FILEBASE_BUCKET فـ .env'}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => void storageRunTest()} disabled={storageTesting}
                    className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-4 py-2 text-xs font-bold uppercase tracking-wider text-white transition hover:opacity-90 disabled:opacity-40">
                    {storageTesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />} اختبار الاتصال + رفع/جلب
                  </button>
                  <button onClick={() => void loadStorage()}
                    className="rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-bold text-white/60 transition hover:bg-white/10">
                    <RefreshCw className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {d.configured && (
                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {[
                    ['ملفات مخزنة', String(d.usage.objects)],
                    ['فيديوهات', String(d.usage.videos)],
                    ['الحجم الكلي', `${d.usage.totalMb.toFixed(1)} MB`],
                    ['انقطاعات تعافات', String(d.staleReset)],
                  ].map(([label, val]) => (
                    <div key={label} className="rounded-xl border border-white/10 bg-black/30 p-3 text-center">
                      <div className="text-lg font-black text-[#ff2d78]">{val}</div>
                      <div className="text-[10px] uppercase tracking-wider text-white/45">{label}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* test result */}
              {storageTest && (
                <div className="mt-4 space-y-1.5 rounded-xl border border-white/10 bg-black/30 p-4">
                  {storageTest.steps.map((s, i) => (
                    <div key={i} className="flex items-start gap-2 text-xs">
                      {s.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" /> : <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />}
                      <span className="font-bold text-white/80">{s.name}</span>
                      <span className={s.ok ? 'text-white/50' : 'text-red-300'}>{s.detail}{s.ms ? ` (${s.ms}ms)` : ''}</span>
                    </div>
                  ))}
                </div>
              )}
            </NeonCard>

            {/* settings */}
            {d.configured && (
              <NeonCard className="p-6">
                <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white/80">سياسة التخزين</h3>
                <div className="space-y-3">
                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                    <span className="text-sm text-white/70">رفع تلقائي للمصدر بعد المعالجة</span>
                    <input type="checkbox" checked={d.settings.storageUploadEnabled}
                      onChange={(e) => void storageAction('patch', async () => {
                        await fetch('/api/storage', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storageUploadEnabled: e.target.checked }) });
                      })}
                      className="h-5 w-5 accent-[#ff2d78]" />
                  </label>
                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                    <span className="text-sm text-white/70">حيد النسخة المحلية بعد التحقق من الرفع<br /><span className="text-[11px] text-white/40">تفرغ الديسك — pipeline كيجيب الملف من التخزين ملي يحتاجو</span></span>
                    <input type="checkbox" checked={d.settings.storageDeleteLocalAfterUpload}
                      onChange={(e) => void storageAction('patch', async () => {
                        await fetch('/api/storage', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storageDeleteLocalAfterUpload: e.target.checked }) });
                      })}
                      className="h-5 w-5 accent-[#ff2d78]" />
                  </label>
                  <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                    <span className="text-sm text-white/70">مدة الاحتفاظ فالتخزين (0 = للأبد)</span>
                    <div className="flex items-center gap-2">
                      <input type="number" min={0} max={3650} defaultValue={d.settings.storageRetentionDays}
                        onBlur={(e) => void storageAction('patch', async () => {
                          await fetch('/api/storage', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storageRetentionDays: Number(e.target.value) || 0 }) });
                        })}
                        className="w-16 rounded-lg border border-white/15 bg-black/40 px-2 py-1 text-center text-sm font-bold text-white outline-none" dir="ltr" />
                      <span className="text-xs text-white/40">يوم</span>
                      <button onClick={() => void storageAction('prune', async () => {
                        const r = await fetch('/api/storage', { method: 'POST' });
                        const res = await r.json();
                        notify(`الاحتفاظ: تحيدو ${res.deleted?.length ?? 0} كائن قديم`);
                      })} disabled={storageBusy === 'prune'}
                        className="rounded-lg bg-white/5 px-3 py-1.5 text-xs font-bold text-[#f9a8d4] transition hover:bg-white/10 disabled:opacity-40">
                        {storageBusy === 'prune' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'نظف دابا'}
                      </button>
                    </div>
                  </div>
                </div>
              </NeonCard>
            )}

            {/* per-video sync */}
            <NeonCard className="p-6">
              <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white/80">مزامنة الفيديوهات (المصدر)</h3>
              {d.videos.length === 0 ? (
                <p className="text-sm text-white/40">مازال ماكاينش فيديوهات.</p>
              ) : (
                <div className="space-y-2">
                  {d.videos.map((v) => (
                    <div key={v.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-bold text-white">{v.filename}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-white/45">
                          {statusBadge(v)}
                          <span>{v.sizeMb} MB</span>
                          <span className={v.localExists ? 'text-emerald-400' : 'text-white/30'}>{v.localExists ? '● محلي كاين' : '○ محلي محيود'}</span>
                          {v.storageKey && <span className="font-mono text-white/35">{v.storageKey}</span>}
                          {v.storageError && <span className="text-red-300">{v.storageError}</span>}
                        </div>
                        {v.progress && v.uploading && (
                          <div className="mt-2">
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                              <div className="h-full rounded-full bg-gradient-to-r from-[#b967ff] to-[#ff2d78]" style={{ width: `${Math.max(3, v.progress.percent)}%` }} />
                            </div>
                            <div className="mt-1 text-[10px] text-white/50">
                              {v.progress.kind === 'upload' ? 'كنيرفع' : 'كنجيب'} {v.progress.percent}% · {v.progress.mb}/{v.progress.totalMb} MB
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          onClick={() => void storageAction(`up-${v.id}`, async () => {
                            const r = await fetch(`/api/storage/upload/${v.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
                            const res = await r.json();
                            if (!r.ok) throw new Error(res.error ?? 'فشل الرفع');
                            notify('الرفع بدا ⬆️ — تبّع التقدم هنا');
                          })}
                          disabled={storageBusy === `up-${v.id}` || v.uploading || !d.configured || !v.localExists}
                          className="flex items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 text-xs font-bold text-white/70 transition hover:bg-white/10 disabled:opacity-30">
                          {storageBusy === `up-${v.id}` || v.uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudUpload className="h-3.5 w-3.5" />} رفع
                        </button>
                        <button
                          onClick={() => void storageAction(`get-${v.id}`, async () => {
                            const r = await fetch('/api/storage/retrieve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoId: v.id }) });
                            const res = await r.json();
                            if (!r.ok) throw new Error(res.error ?? 'فشل الجلب');
                            notify(res.message);
                          })}
                          disabled={storageBusy === `get-${v.id}` || !d.configured || !v.storageKey}
                          className="flex items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 text-xs font-bold text-white/70 transition hover:bg-white/10 disabled:opacity-30">
                          {storageBusy === `get-${v.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} جلب
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </NeonCard>

            {/* stored objects */}
            <NeonCard className="p-6">
              <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white/80">الملفات المخزنة فالـBucket</h3>
              {d.listingError && <div className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{d.listingError}</div>}
              {d.listing.length === 0 ? (
                <p className="text-sm text-white/40">{d.configured ? 'الـBucket خاوي — مازال ماكاينش ملفات.' : 'ماشي مربوط بعد.'}</p>
              ) : (
                <div className="space-y-1.5">
                  {d.listing.map((o) => (
                    <div key={o.key} className="flex items-center gap-3 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-xs">
                      <FileVideo className={`h-4 w-4 shrink-0 ${o.isVideo ? 'text-[#ff2d78]' : 'text-white/30'}`} />
                      <span className="min-w-0 flex-1 truncate font-mono text-white/70">{o.key}</span>
                      <span className="shrink-0 text-white/45">{o.sizeMb} MB</span>
                      <span className="shrink-0 text-white/35">{new Date(o.lastModified).toLocaleDateString()}</span>
                      <button
                        onClick={() => void storageAction(`del-${o.key}`, async () => {
                          const r = await fetch(`/api/storage/objects?key=${encodeURIComponent(o.key)}`, { method: 'DELETE' });
                          const res = await r.json();
                          if (!r.ok) throw new Error(res.error ?? 'فشل الحيد');
                          notify('الكائن تحيد من التخزين 🗑️');
                        })}
                        disabled={storageBusy === `del-${o.key}`}
                        className="shrink-0 rounded-md bg-red-500/10 p-1.5 text-red-400 transition hover:bg-red-500/20 disabled:opacity-30">
                        {storageBusy === `del-${o.key}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </NeonCard>

            {/* setup help when not configured */}
            {!d.configured && (
              <NeonCard className="p-6">
                <h3 className="mb-2 text-sm font-bold uppercase tracking-wider text-white/80">كيفاش تجيب الـCredentials ديال Filebase</h3>
                <ol className="list-inside list-decimal space-y-1.5 text-sm leading-relaxed text-white/55">
                  <li>سجل فـ <span className="font-mono text-[#f9a8d4]">filebase.com</span> (حساب مجاني).</li>
                  <li>من الأccount → <b>Access Keys</b> → Create Access Key — غادي يعطيك Access Key و Secret Key.</li>
                  <li>من <b>Buckets</b> → Create Bucket — سميه مثلاً <span className="font-mono">gta6-vibes</span> (اختيار File System: S3).</li>
                  <li>زيد هاد الأسطر فـ <span className="font-mono">.env</span> فالمشروع وعاود شغل السيرفر:</li>
                </ol>
                <pre className="mt-3 overflow-x-auto rounded-xl border border-white/10 bg-black/50 p-4 font-mono text-xs leading-relaxed text-white/70" dir="ltr">{`FILEBASE_ACCESS_KEY=...your-access-key...
FILEBASE_SECRET_KEY=...your-secret-key...
FILEBASE_BUCKET=gta6-vibes
# FILEBASE_ENDPOINT=https://s3.filebase.com   (اختياري — هادا الافتراضي)`}</pre>
              </NeonCard>
            )}
          </>
        )}
      </div>
    );
  }

  function TelegramSection() {
    const st = tgData?.status;
    const clips = tgData?.clips ?? [];
    const cfg = tgData?.settings;
    const tgStatusBadge = (v: TgClipT) => {
      const map: Record<string, [string, string]> = {
        pending: ['فالطابور', 'bg-yellow-500/15 text-yellow-400'],
        uploading: ['كنيرفع…', 'bg-blue-500/15 text-blue-400'],
        stored: ['مخزن ✅', 'bg-emerald-500/15 text-emerald-400'],
        failed: ['فشل', 'bg-red-500/15 text-red-400'],
      };
      const [label, cls] = map[v.status] ?? map.pending;
      return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${cls}`}>{label}</span>;
    };
    const kindBadge = (k: string) => {
      const map: Record<string, [string, string]> = {
        main: ['أساسية', 'bg-[#b967ff]/20 text-[#d0a4ff]'],
        wild: ['WILD', 'bg-[#ff2d78]/20 text-[#ff8fb0]'],
        romance: ['رومانس', 'bg-pink-500/15 text-pink-300'],
        tips: ['TIPS', 'bg-[#ff8c42]/20 text-[#ffb37d]'],
      };
      const [label, cls] = map[k] ?? ['?', 'bg-white/10 text-white/60'];
      return <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-black uppercase ${cls}`}>{label}</span>;
    };
    return (
      <div className="space-y-6">
        <SectionTitle icon={Send} title="تيليجرام سحابي" subtitle="TCSE — تخزين الكليبات فتيليجرام بأجزاء 19MB، والديسك يبقى خاوي. اختياري 100%: مطفي افتراضياً، والسيرفر خدام عادي بلا بيه." />

        {!st || !cfg ? (
          <NeonCard className="p-8"><Loader2 className="h-6 w-6 animate-spin text-white/40" /></NeonCard>
        ) : (
          <>
            {/* ── master toggle (ON-DEMAND) ── */}
            <NeonCard className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <span className={`flex h-12 w-12 items-center justify-center rounded-2xl ${st.enabled ? 'bg-emerald-500/15' : 'bg-white/5'}`}>
                    {st.enabled ? <HardDrive className="h-6 w-6 text-emerald-400" /> : <CloudOff className="h-6 w-6 text-white/40" />}
                  </span>
                  <div>
                    <div className="text-base font-black text-white">
                      Telegram Cloud Storage: {st.enabled ? 'ON 🟢' : 'OFF ⚪'}
                    </div>
                    <div className="text-xs text-white/45">
                      {st.enabled
                        ? 'الكليبات الجديدة غادي تتقطع لأجزاء 19MB وترفع لتيليجرام، والأصل المحلي يتحيد بعد التحقق'
                        : 'مطفي — السيرفر خدام بالضبط كيما قبل (صفر تغيير فالسلوك)'}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => {
                    const msg = st.enabled
                      ? 'غادي تطفي التخزين السحابي — السيرفر يبقى خدام عادي. مكمل؟'
                      : 'غادي تشعل تخزين تيليجرام: الكليبات الجديدة غادي ترفع لأجزاء فتيليجرام. مكمل؟';
                    if (!window.confirm(msg)) return;
                    void tgAction('toggle', { action: 'toggle', enabled: !st.enabled }, st.enabled ? 'التخزين تطفى ⚪' : 'التخزين شعل 🟢');
                  }}
                  disabled={tgBusy === 'toggle'}
                  className={`flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-black uppercase tracking-wider text-white transition disabled:opacity-40 ${
                    st.enabled ? 'bg-gradient-to-r from-red-500 to-[#ff2d78] hover:opacity-90' : 'bg-gradient-to-r from-[#b967ff] to-[#ff2d78] hover:opacity-90'
                  }`}>
                  {tgBusy === 'toggle' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  {st.enabled ? 'طفي' : 'شعل'}
                </button>
              </div>

              {/* connection */}
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['بوت التخزين', st.connection?.ok ? `@${st.connection.username ?? ''}` : (st.connection?.error ?? 'غير مربوط'), st.connection?.ok],
                  ['محادثة التخزين', cfg.tgChatId ? cfg.tgChatId : 'ماشي مربوطة', Boolean(cfg.tgChatId)],
                  ['بوت التحكم', st.controlBot.running ? 'خدام 🟢' : (st.controlBot.configured ? 'مربوط (ماشي شغال)' : 'غير مربوط'), st.controlBot.running],
                  ['محادثة المدير', cfg.tgAdminChatId ? cfg.tgAdminChatId : 'صيفط /start للبوت', Boolean(cfg.tgAdminChatId)],
                ].map(([label, val, ok]) => (
                  <div key={String(label)} className="rounded-xl border border-white/10 bg-black/30 p-3">
                    <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-white/45">
                      {ok ? <Check className="h-3 w-3 text-emerald-400" /> : <X className="h-3 w-3 text-red-400" />} {label}
                    </div>
                    <div className={`mt-0.5 truncate font-mono text-xs ${ok ? 'text-white/80' : 'text-yellow-300/80'}`} dir="ltr">{String(val)}</div>
                  </div>
                ))}
              </div>
            </NeonCard>

            {/* ── pairing instructions ── */}
            {(!cfg.tgChatId || !st.connection?.ok) && (
              <NeonCard className="p-6">
                <h3 className="mb-3 flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80"><MessagesSquare className="h-4 w-4 text-[#ff2d78]" /> ربط تيليجرام (خطوتين)</h3>
                <ol className="list-inside list-decimal space-y-1.5 text-sm leading-relaxed text-white/55">
                  <li>حل تيليجرام وصيفط <span className="font-mono text-[#f9a8d4]">/start</span> لبوت التخزين <span className="font-mono text-[#f9a8d4]">@gtaviclup_bot</span> (ولا لمجموعة وحدة والبوت عضو فيها).</li>
                  <li>رجع هنا ودوز «رصد المحادثة» — الاستوديو غادي يلقى chat_id ويسجلها بوحدو.</li>
                </ol>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button onClick={() => void tgAction('pair', { action: 'pair' }, 'تم الربط ✅')}
                    disabled={tgBusy === 'pair'}
                    className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-4 py-2 text-xs font-bold uppercase tracking-wider text-white transition hover:opacity-90 disabled:opacity-40">
                    {tgBusy === 'pair' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />} رصد المحادثة
                  </button>
                  <button onClick={() => void loadTg()} className="rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-bold text-white/60 transition hover:bg-white/10">
                    <RefreshCw className="h-4 w-4" />
                  </button>
                </div>
              </NeonCard>
            )}

            {/* ── stats ── */}
            <NeonCard className="p-6">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {[
                  ['كليبات مخزنة', `${st.counts.storedClips}/${st.counts.clips}`],
                  ['أجزاء (chunks)', String(st.counts.chunks)],
                  ['الحجم المخزن', `${st.counts.storedBytesMb} MB`],
                  ['فاشلين', String(st.counts.failed)],
                  ['الديسك الحر', `${st.diskFreeGb} GB`],
                ].map(([label, val]) => (
                  <div key={label} className="rounded-xl border border-white/10 bg-black/30 p-3 text-center">
                    <div className="text-lg font-black text-[#ff2d78]">{val}</div>
                    <div className="text-[10px] uppercase tracking-wider text-white/45">{label}</div>
                  </div>
                ))}
              </div>

              {/* live transfers */}
              {st.transfers.length > 0 && (
                <div className="mt-4 space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-white/60">نقل نشيط</h4>
                  {st.transfers.map((t) => (
                    <div key={t.ref} className="rounded-xl border border-white/10 bg-black/30 p-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono text-white/70" dir="ltr">{t.ref}</span>
                        <span className="text-white/50">{t.kindOp === 'upload' ? '⬆️ رفع' : '⬇️ استرجاع'} {t.percent}% · {t.chunksDone}/{t.chunksTotal}</span>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div className="h-full rounded-full bg-gradient-to-r from-[#b967ff] to-[#ff2d78] transition-all" style={{ width: `${Math.max(3, t.percent)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* actions */}
              <div className="mt-4 flex flex-wrap gap-2">
                <button onClick={() => void tgRunTest()} disabled={tgTesting}
                  className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-4 py-2 text-xs font-bold uppercase tracking-wider text-white transition hover:opacity-90 disabled:opacity-40">
                  {tgTesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />} اختبار رفع/جلب (SHA-256)
                </button>
                <button onClick={() => void tgAction('retry', { action: 'retry' }, 'عاود الفاشلين ✅')} disabled={tgBusy === 'retry'}
                  className="flex items-center gap-2 rounded-xl bg-white/5 px-4 py-2 text-xs font-bold text-white/70 transition hover:bg-white/10 disabled:opacity-40">
                  {tgBusy === 'retry' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} عاود الفاشلين ({st.counts.failed})
                </button>
                <button onClick={() => void tgAction('recover', { action: 'recover' }, 'تعافى الانقطاعات ✅')} disabled={tgBusy === 'recover'}
                  className="flex items-center gap-2 rounded-xl bg-white/5 px-4 py-2 text-xs font-bold text-white/70 transition hover:bg-white/10 disabled:opacity-40">
                  {tgBusy === 'recover' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Activity className="h-4 w-4" />} تعافي الانقطاعات
                </button>
                <button onClick={() => void tgAction('prune', { action: 'prune' }, 'التنظيف كمّل ✅')} disabled={tgBusy === 'prune'}
                  className="flex items-center gap-2 rounded-xl bg-white/5 px-4 py-2 text-xs font-bold text-white/70 transition hover:bg-white/10 disabled:opacity-40">
                  {tgBusy === 'prune' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />} نظف حسب المدة
                </button>
                <button onClick={() => void tgAction(st.controlBot.running ? 'bot-stop' : 'bot-start', { action: st.controlBot.running ? 'bot-stop' : 'bot-start' }, 'تسجل ✅')}
                  disabled={tgBusy === 'bot-start' || tgBusy === 'bot-stop'}
                  className="flex items-center gap-2 rounded-xl bg-white/5 px-4 py-2 text-xs font-bold text-white/70 transition hover:bg-white/10 disabled:opacity-40">
                  <MessagesSquare className="h-4 w-4" /> {st.controlBot.running ? 'وقف بوت التحكم' : 'شغل بوت التحكم'}
                </button>
              </div>

              {/* test result */}
              {tgTest && (
                <div className="mt-4 space-y-1.5 rounded-xl border border-white/10 bg-black/30 p-4">
                  {tgTest.steps.map((s, i) => (
                    <div key={i} className="flex items-start gap-2 text-xs">
                      {s.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" /> : <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />}
                      <span className="font-bold text-white/80">{s.name}</span>
                      <span className={s.ok ? 'text-white/50' : 'text-red-300'}>{s.detail}{s.ms ? ` (${s.ms}ms)` : ''}</span>
                    </div>
                  ))}
                </div>
              )}
            </NeonCard>

            {/* ── policy config ── */}
            <NeonCard className="p-6">
              <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white/80">سياسة التخزين</h3>
              <div className="space-y-3">
                <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                  <span className="text-sm text-white/70">حجم الجزء (MB) — 19 هو الحد الآمن للتحميل من Bot API</span>
                  <input type="number" min={1} max={19} defaultValue={cfg.tgChunkSizeMb}
                    onBlur={(e) => void tgPatch({ tgChunkSizeMb: Number(e.target.value) || 19 })}
                    className="w-16 rounded-lg border border-white/15 bg-black/40 px-2 py-1 text-center text-sm font-bold text-white outline-none" dir="ltr" />
                </div>
                <label className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                  <span className="text-sm text-white/70">حيد النسخة المحلية بعد التحقق الكامل<br /><span className="text-[11px] text-white/40">الأصل يتحيد فقط منين كل الأجزاء يتحققو عند تيليجرام</span></span>
                  <input type="checkbox" checked={cfg.tgDeleteLocalAfterUpload}
                    onChange={(e) => void tgPatch({ tgDeleteLocalAfterUpload: e.target.checked })}
                    className="h-5 w-5 accent-[#ff2d78]" />
                </label>
                <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                  <span className="text-sm text-white/70">مدة الاحتفاظ فتيليجرام (0 = للأبد)</span>
                  <div className="flex items-center gap-2">
                    <input type="number" min={0} max={3650} defaultValue={cfg.tgRetentionDays}
                      onBlur={(e) => void tgPatch({ tgRetentionDays: Number(e.target.value) || 0 })}
                      className="w-16 rounded-lg border border-white/15 bg-black/40 px-2 py-1 text-center text-sm font-bold text-white outline-none" dir="ltr" />
                    <span className="text-xs text-white/40">يوم</span>
                  </div>
                </div>
              </div>
            </NeonCard>

            {/* ── history: stored clips ── */}
            <NeonCard className="p-6">
              <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white/80">سجل التخزين ({clips.length})</h3>
              {clips.length === 0 ? (
                <p className="text-sm text-white/40">{st.enabled ? 'السجل خاوي — أول كليب جديد غادي يظهر هنا.' : 'الميزة مطفية — شعلها باش تبدا.'}</p>
              ) : (
                <div className="space-y-2">
                  {clips.map((c) => (
                    <div key={c.id} className="rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {kindBadge(c.kind)}
                            <span className="truncate text-sm font-bold text-white">{c.filename}</span>
                            {tgStatusBadge(c)}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-white/45">
                            <span>{c.sizeMb} MB</span>
                            <span>أجزاء {c.uploadedChunks}/{c.totalChunks}</span>
                            <span className="font-mono text-white/30" dir="ltr">sha256:{c.sha256.slice(0, 12)}…</span>
                            <span className={c.localDeleted ? 'text-emerald-400' : 'text-white/30'}>{c.localDeleted ? '● المحلي محيود' : '● المحلي كاين'}</span>
                            {c.restoredPath && <span className="text-blue-300">↩ مسترجع للنشر</span>}
                            {c.error && <span className="text-red-300">{c.error}</span>}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button onClick={() => void tgAction(`restore-${c.id}`, { action: 'restore', kind: c.kind, clipId: c.clipId }, 'الاسترجاع بدا ⬇️ — تبع التقدم هنا')}
                            disabled={tgBusy === `restore-${c.id}` || c.status !== 'stored'}
                            className="flex items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 text-xs font-bold text-white/70 transition hover:bg-white/10 disabled:opacity-30">
                            {tgBusy === `restore-${c.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} استرجاع
                          </button>
                          <button onClick={() => void tgAction(`del-local-${c.id}`, { action: 'delete-local', kind: c.kind, clipId: c.clipId }, 'النسخة المحلية تحيدات 🧹')}
                            disabled={tgBusy === `del-local-${c.id}` || c.status !== 'stored' || c.localDeleted}
                            className="flex items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 text-xs font-bold text-white/70 transition hover:bg-white/10 disabled:opacity-30">
                            {tgBusy === `del-local-${c.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudUpload className="h-3.5 w-3.5" />} حيد المحلي
                          </button>
                          <button onClick={() => { if (window.confirm('مسح نهائي: الأجزاء من تيليجرام + السجلات؟')) void tgAction(`purge-${c.id}`, { action: 'purge', kind: c.kind, clipId: c.clipId }, 'تسحب ✅'); }}
                            disabled={tgBusy === `purge-${c.id}`}
                            className="shrink-0 rounded-lg bg-red-500/10 p-1.5 text-red-400 transition hover:bg-red-500/20 disabled:opacity-30">
                            {tgBusy === `purge-${c.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      </div>
                      {/* per-chunk strip */}
                      {c.chunks.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {c.chunks.map((ch) => (
                            <span key={ch.index} title={`part_${String(ch.index).padStart(3, '0')} · ${ch.status} · ${(ch.sizeBytes / 1024 / 1024).toFixed(1)}MB${ch.error ? ' · ' + ch.error : ''}`}
                              className={`rounded px-1.5 py-0.5 font-mono text-[9px] ${
                                ch.status === 'uploaded' ? 'bg-emerald-500/15 text-emerald-400' :
                                ch.status === 'uploading' ? 'bg-blue-500/15 text-blue-400' :
                                ch.status === 'failed' ? 'bg-red-500/15 text-red-400' : 'bg-white/10 text-white/40'
                              }`} dir="ltr">
                              p{String(ch.index).padStart(3, '0')}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </NeonCard>

            {/* ── logs ── */}
            <NeonCard className="p-6">
              <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white/80">السجل المفصل</h3>
              {st.logs.length === 0 ? (
                <p className="text-sm text-white/40">مازال ماكاينش أحداث.</p>
              ) : (
                <div className="space-y-1 font-mono text-[11px]" dir="rtl">
                  {st.logs.map((l, i) => (
                    <div key={i} className={`flex gap-2 rounded px-2 py-0.5 ${
                      l.level === 'err' ? 'bg-red-500/10 text-red-300' :
                      l.level === 'ok' ? 'bg-emerald-500/10 text-emerald-300' :
                      l.level === 'warn' ? 'bg-yellow-500/10 text-yellow-300' : 'text-white/50'
                    }`}>
                      <span className="shrink-0 text-white/30" dir="ltr">{new Date(l.ts).toLocaleTimeString()}</span>
                      <span className="shrink-0 text-white/35" dir="ltr">[{l.clipRef}]</span>
                      <span className="min-w-0 flex-1">{l.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </NeonCard>

            {/* ── setup help ── */}
            <NeonCard className="p-6">
              <h3 className="mb-2 text-sm font-bold uppercase tracking-wider text-white/80">كيفاش خدمة النظام خدامة</h3>
              <ol className="list-inside list-decimal space-y-1.5 text-sm leading-relaxed text-white/55">
                <li>شعل <b>Telegram Cloud Storage</b> من الزر فوق — بدون هاد الخطوة ما كيتغير والو.</li>
                <li>صيفط <span className="font-mono text-[#f9a8d4]">/start</span> لـ<b>@gtaviclup_bot</b> ودوز «رصد المحادثة» (محادثة التخزين).</li>
                <li>صيفط <span className="font-mono text-[#f9a8d4]">/start</span> لـ<b>@gtavis_bot</b> — هادا بوت التحكم: قائمة بأزرار + أوامر AI مباشرة من تيليجرام.</li>
                <li>الكليبات الجديدة تتقطع لأجزاء 19MB وترفع بترتيبها (part_001, part_002 …) مع SHA-256 لكل جزء.</li>
                <li>منين النشر يطلب الفيديو: يجيب الأجزاء بالترتيب، يتحقق من SHA-256 الكامل، وينشر — ومن بعد يحيد النسخة المسترجعة.</li>
              </ol>
              <pre className="mt-3 overflow-x-auto rounded-xl border border-white/10 bg-black/50 p-4 font-mono text-xs leading-relaxed text-white/70" dir="ltr">{`# .env (تقدر تبدلها من هنا ولا من الإعدادات)
TELEGRAM_STORAGE_ENABLED=false   # OFF افتراضياً
TELEGRAM_BOT_TOKEN=***  (بوت التخزين @gtaviclup_bot)
TELEGRAM_CONTROL_BOT_TOKEN=***  (بوت التحكم @gtavis_bot)
TELEGRAM_CHAT_ID=                # كيتعبى تلقائياً بعد الربط
TELEGRAM_CHUNK_SIZE_MB=19`}</pre>
            </NeonCard>
          </>
        )}
      </div>
    );
  }

  /* 🌐 BROWS SECTION — full real-browser hunt manager */
  function BrowsSection() {
    const [browsQuery, setBrowsQuery] = useState(settings?.browsQuery || 'gta 6');
    const [browsBusy, setBrowsBusy] = useState(false);
    const [browsRes, setBrowsRes] = useState<BrowsHuntT | null>(null);
    const [browsImporting, setBrowsImporting] = useState<string | null>(null);
    const [browsAt, setBrowsAt] = useState<string | null>(null);

    /* restore last hunt result on mount (server keeps it in memory) */
    useEffect(() => {
      let dead = false;
      (async () => {
        try {
          const r = await fetch('/api/brows');
          if (!r.ok || dead) return;
          const d = await safeJson(r) as { busy?: boolean; last?: { at: string; query: string; result: BrowsHuntT } | null };
          if (d.last?.result) { setBrowsRes(d.last.result); setBrowsAt(d.last.at); }
          if (d.busy && !dead) { setBrowsBusy(true); }
        } catch { /* ignore */ }
      })();
      return () => { dead = true; };
    }, []);

    const browsHuntNow = async () => {
      setBrowsBusy(true);
      setBrowsRes(null);
      notify('🌐 Brows كيفتح المتصفح ويقلب على محتوى GTA VI… (10-60 ث)');
      try {
        const r = await fetch('/api/brows', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'hunt', query: browsQuery }) });
        const d = await safeJson(r);
        if (!r.ok) throw new Error(String(d.error ?? 'فشل البحث'));
        setBrowsRes({ ...(d.result ?? d), query: d.query, at: d.at } as BrowsHuntT);
        setBrowsAt(typeof d.at === 'string' ? d.at : null);
        notify('🌐 Brows لقا نتائج — شوفهم تحت');
      } catch (e) { notify((e as Error).message, 'err'); }
      finally { setBrowsBusy(false); }
    };
    const browsImport = async (url: string) => {
      setBrowsImporting(url);
      try {
        const r = await fetch('/api/brows', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'import', url }) });
        const d = await safeJson(r);
        if (!r.ok) throw new Error(String(d.error ?? 'فشل الاستيراد'));
        notify('📥 تحمّل وبدى التحليل — بوابة GTA غادي تحقق المحتوى');
      } catch (e) { notify((e as Error).message, 'err'); }
      finally { setBrowsImporting(null); }
    };

    const gtaChannels = browsRes?.kick_channels?.filter((c) => c.gta6) ?? [];

    return (
      <div className="space-y-6">
        <SectionTitle icon={Globe} title="متصفح البحث — Brows" subtitle="مدير البحث الحقيقي بمتصفح browser-use على Kick و YouTube" />

        {/* hunt controls */}
        <NeonCard className="p-6">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#42c8ff]/15"><Globe className="h-4 w-4 text-[#42c8ff]" /></span>
              بحث جديد بمتصفح حقيقي
            </h3>
            {browsBusy && <span className="flex items-center gap-1.5 text-[11px] font-bold text-[#42c8ff]"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Chromium خدام… كيقلب فالمواقع</span>}
            {!browsBusy && browsAt && <span className="text-[11px] text-white/35">آخر بحث: {new Date(browsAt).toLocaleString('ar')}</span>}
          </div>
          <p className="mb-4 text-xs leading-relaxed text-white/45">
            كيتجاوز الحجب ويجيب قنوات Kick وVODs ونتائج YouTube — كل استيراد كيدوز من بوابة تحقق GTA قبل أي معالجة ولا نشر.
          </p>
          <div className="flex gap-2">
            <input value={browsQuery} onChange={(e) => setBrowsQuery(e.target.value)} placeholder="gta 6"
              onKeyDown={(e) => { if (e.key === 'Enter' && browsQuery.trim() && !browsBusy) void browsHuntNow(); }}
              className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-4 py-2.5 text-sm text-white placeholder:text-white/25 focus:border-[#42c8ff]/60 focus:outline-none" />
            <button onClick={() => void browsHuntNow()} disabled={browsBusy || !browsQuery.trim()}
              className="flex shrink-0 items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#42c8ff] to-[#b967ff] px-5 py-2.5 text-sm font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(66,200,255,0.3)] disabled:opacity-40">
              {browsBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe className="h-4 w-4" />} Brows
            </button>
          </div>
          <p className="mt-2 text-[10px] text-white/30">القيمة الافتراضية كتتغير من الإعدادات ← خيارات المتصفح (Brows).</p>
        </NeonCard>

        {/* results */}
        {browsRes && (
          <div className="grid gap-5 lg:grid-cols-2">
            {(browsRes.kick_vods?.length ?? 0) > 0 && (
              <NeonCard className="p-5">
                <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-white/60">🎬 VODs GTA VI من Kick — كليكي استيراد باش يتحلل ويولد Shorts</h3>
                <div className="space-y-2">
                  {browsRes.kick_vods!.map((v) => (
                    <div key={v.url} className="flex items-center justify-between gap-2 rounded-lg border border-white/5 bg-black/30 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-white">{v.title || v.url}</div>
                        <div className="text-[10px] text-[#42c8ff]">kick/{v.channel}</div>
                      </div>
                      <button onClick={() => void browsImport(v.url)} disabled={browsImporting !== null}
                        className="flex shrink-0 items-center gap-1 rounded-md bg-[#42c8ff]/20 px-2.5 py-1.5 text-[10px] font-bold text-[#42c8ff] hover:bg-[#42c8ff]/30 disabled:opacity-40">
                        {browsImporting === v.url ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />} استيراد
                      </button>
                    </div>
                  ))}
                </div>
              </NeonCard>
            )}
            {(browsRes.youtube?.length ?? 0) > 0 && (
              <NeonCard className="p-5">
                <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-white/60">▶️ نتائج YouTube (متصفح حقيقي)</h3>
                <div className="space-y-2">
                  {browsRes.youtube!.map((v) => (
                    <div key={v.url} className="flex items-center justify-between gap-2 rounded-lg border border-white/5 bg-black/30 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-white">{v.title}</div>
                        <div className="truncate text-[10px] text-white/35">{v.url}</div>
                      </div>
                      <button onClick={() => void browsImport(v.url)} disabled={browsImporting !== null}
                        className="flex shrink-0 items-center gap-1 rounded-md bg-[#ff2d78]/20 px-2.5 py-1.5 text-[10px] font-bold text-[#ff5fa2] hover:bg-[#ff2d78]/30 disabled:opacity-40">
                        {browsImporting === v.url ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />} استيراد
                      </button>
                    </div>
                  ))}
                </div>
              </NeonCard>
            )}
            {gtaChannels.length > 0 && (
              <NeonCard className="p-5 lg:col-span-2">
                <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-white/60">👥 قنوات GTA VI حية — زيدوها فالإعدادات (wildKickChannels / hunterKickChannels) باش الكرون يصيب منهم</h3>
                <div className="flex flex-wrap gap-2">
                  {gtaChannels.map((c) => (
                    <span key={c.channel} className="rounded-md border border-[#42c8ff]/30 bg-[#42c8ff]/10 px-2.5 py-1.5 text-[11px] font-bold text-[#42c8ff]" title={c.cardText}>
                      kick/{c.channel}
                    </span>
                  ))}
                </div>
              </NeonCard>
            )}
            {(browsRes.kick_vods?.length ?? 0) === 0 && (browsRes.youtube?.length ?? 0) === 0 && gtaChannels.length === 0 && (
              <NeonCard className="p-8 text-center lg:col-span-2">
                <p className="text-sm text-white/45">آخر بحث ما جابش نتائج — جرب كلمة أخرى (مثلاً <span className="font-mono text-white/60">gta 6 gameplay</span>).</p>
              </NeonCard>
            )}
          </div>
        )}
        {!browsRes && !browsBusy && (
          <NeonCard className="p-8 text-center">
            <Globe className="mx-auto mb-3 h-8 w-8 text-white/20" />
            <p className="text-sm text-white/45">مازال ماكاينش بحث — دخّل كلمة البحث فوق وكليكي <b className="text-[#42c8ff]">Brows</b>.</p>
          </NeonCard>
        )}
      </div>
    );
  }

  function SettingsSection() {
    if (!settings) return <NeonCard className="p-8"><Loader2 className="h-6 w-6 animate-spin text-white/40" /></NeonCard>;
    const num = (label: string, key: keyof SettingsT, min: number, max: number, hint: string) => (
      <div className="flex items-center justify-between gap-4 py-3">
        <div>
          <div className="text-sm font-semibold text-white">{label}</div>
          <div className="text-xs text-white/40">{hint}</div>
        </div>
        <input
          type="number" min={min} max={max} defaultValue={settings[key] as number}
          onBlur={(e) => {
            const v = Math.max(min, Math.min(max, Number(e.target.value)));
            void saveSettings({ [key]: v } as Partial<SettingsT>);
          }}
          className="w-24 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:border-[#b967ff] focus:outline-none"
        />
      </div>
    );
    return (
      <div className="space-y-6">
        <SectionTitle icon={Settings2} title="الإعدادات" subtitle="المعالجة، موديلات AI، العلامة و التخزين" />
        <div className="grid gap-6 lg:grid-cols-2">
          <NeonCard className="p-6">
            <h3 className="mb-2 text-sm font-bold uppercase tracking-wider text-white/80">المعالجة</h3>
            {num('أقصر مدة قصّة', 'clipMinDuration', 5, 60, 'ثواني — أقصر Short مسموح')}
            {num('أطول مدة قصّة', 'clipMaxDuration', 10, 90, 'ثواني — أطول Short مسموح')}
            {num('حجم القطعة', 'chunkSeconds', 60, 3600, 'قطع منطقية للتسجيلات الطويلة')}
            {num('حساسية المشاهد', 'sceneThreshold', 10, 80, 'حساسية تغيير المشاهد (×0.01)')}
            {num('أقصى قصّات لكل فيديو', 'maxClips', 1, 20, 'أحسن اللحظات بلا تداخل')}
            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="text-sm font-semibold text-white">الترجمة النصية</div>
                <div className="text-xs text-white/40">حرق ترجمات .srt إلا كانو (اختياري)</div>
              </div>
              <button
                onClick={() => void saveSettings({ subtitlesEnabled: !settings.subtitlesEnabled })}
                className={`rounded-full px-4 py-1.5 text-xs font-bold uppercase ${settings.subtitlesEnabled ? 'bg-emerald-500/20 text-emerald-400' : 'bg-white/10 text-white/40'}`}>
                {settings.subtitlesEnabled ? 'خدام' : 'واقف'}
              </button>
            </div>
            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="text-sm font-semibold text-white">ترجمة متزامنة كلمة بكلمة 🎬</div>
                <div className="text-xs text-white/40">faster-whisper كيحلل الصوت ويحرق كابشن عربي/إنجليزي متزامن — قاعدة كلمات من clips-studio</div>
              </div>
              <button
                onClick={() => void saveSettings({ captionsEnabled: !(settings.captionsEnabled ?? true) })}
                className={`rounded-full px-4 py-1.5 text-xs font-bold uppercase ${(settings.captionsEnabled ?? true) ? 'bg-emerald-500/20 text-emerald-400' : 'bg-white/10 text-white/40'}`}>
                {(settings.captionsEnabled ?? true) ? 'خدام' : 'واقف'}
              </button>
            </div>
            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="text-sm font-semibold text-white">الإطار الطولي</div>
                <div className="text-xs text-white/40">crop = تقص مركزي (كلوز أب) · blur = الإطار كامل فوق خلفية مبلورة (fit_blur من clips-studio)</div>
              </div>
              <select
                defaultValue={settings.verticalFraming ?? 'blur'}
                onChange={(e) => void saveSettings({ verticalFraming: e.target.value as 'crop' | 'blur' })}
                className="rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:outline-none">
                <option value="blur">كل الإطار + خلفية مبلورة · مقترح</option>
                <option value="crop">تقص مركزي زوم</option>
              </select>
            </div>
          </NeonCard>
          <NeonCard className="p-6">
            <h3 className="mb-2 text-sm font-bold uppercase tracking-wider text-white/80">المخرجات و العلامة</h3>
            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="text-sm font-semibold text-white">نص العلامة المائية</div>
                <div className="text-xs text-white/40">كيتحرق تحت على اليمين فكل Short</div>
              </div>
              <input
                type="text" defaultValue={settings.watermarkText}
                onBlur={(e) => void saveSettings({ watermarkText: e.target.value })}
                className="w-40 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:border-[#b967ff] focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="text-sm font-semibold text-white">مقاس الفيديو</div>
                <div className="text-xs text-white/40">طولي للـ Shorts، ولا عرضي/مربع حسب المنصة</div>
              </div>
              <select
                value={settings.outputWidth === 1080 && settings.outputHeight === 1920 ? '916'
                  : settings.outputWidth === 1080 && settings.outputHeight === 1080 ? '11'
                  : settings.outputWidth === 1920 && settings.outputHeight === 1080 ? '169' : 'custom'}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === '916') void saveSettings({ outputWidth: 1080, outputHeight: 1920 });
                  else if (v === '11') void saveSettings({ outputWidth: 1080, outputHeight: 1080 });
                  else if (v === '169') void saveSettings({ outputWidth: 1920, outputHeight: 1080 });
                }}
                className="rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:outline-none">
                <option value="916">طولي · Shorts 9:16 (1080×1920)</option>
                <option value="11">مربع 1:1 (1080×1080)</option>
                <option value="169">عرضي 16:9 (1920×1080)</option>
                {(() => {
                  const w = settings.outputWidth as number, h = settings.outputHeight as number;
                  const preset = (w === 1080 && h === 1920) || (w === 1080 && h === 1080) || (w === 1920 && h === 1080);
                  return preset ? null : <option value="custom">مخصص ({w}×{h})</option>;
                })()}
              </select>
            </div>
            {num('عرض المخرجات', 'outputWidth', 540, 1920, 'متقدم — الهدف ديال التأطير')}
            {num('طول المخرجات', 'outputHeight', 960, 1920, 'متقدم — الهدف ديال التأطير')}
            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="text-sm font-semibold text-white">جودة الضغط</div>
                <div className="text-xs text-white/40">H.264 CRF / preset ديال x264</div>
              </div>
              <select
                defaultValue={settings.quality}
                onChange={(e) => void saveSettings({ quality: e.target.value })}
                className="rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:outline-none">
                <option value="fast">سريع (CRF 26)</option>
                <option value="balanced">متوازن (CRF 21) · مقترح</option>
                <option value="high">عالي HD (CRF 18)</option>
              </select>
            </div>
            {num('تنقيف الملفات المؤقتة من بعد', 'cleanupTmpHours', 1, 168, 'سوايع — تنظيف تلقائي')}
          </NeonCard>
          <NeonCard className="p-6 lg:col-span-2">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80">
              <BrainCircuit className="h-4 w-4 text-[#b967ff]" /> ربط Z.ai GLM
            </h3>
            <div className="mb-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-white">طبقة AI</div>
                <div className="text-xs text-white/40">وقفها لمعالجة استدلالية بـ FFmpeg فقط</div>
              </div>
              <button
                onClick={() => void saveSettings({ aiEnabled: !settings.aiEnabled })}
                className={`rounded-full px-4 py-1.5 text-xs font-bold uppercase ${settings.aiEnabled ? 'bg-[#b967ff]/20 text-[#b967ff]' : 'bg-white/10 text-white/40'}`}>
                {settings.aiEnabled ? 'خدّام' : 'واقف'}
              </button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">موديل النص (العناوين)</div>
                <input type="text" defaultValue={settings.glmTextModel}
                  onBlur={(e) => void saveSettings({ glmTextModel: e.target.value })}
                  className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:border-[#b967ff] focus:outline-none" />
              </div>
              <div>
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">موديل الرؤية (تقييم اللقطات)</div>
                <input type="text" defaultValue={settings.glmVisionModel}
                  onBlur={(e) => void saveSettings({ glmVisionModel: e.target.value })}
                  className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:border-[#b967ff] focus:outline-none" />
              </div>
            </div>
            <p className="mt-4 text-xs leading-relaxed text-white/35">
              API keys كتخزن فالسيرفر فقط (SDK / environment variables) و عمرو كتبان للواجهة. المزود مودولار — بدل معرفات موديلات GLM هنا بلا ما تلمس كود المعالجة. فالوكيل المحلي ديالك، حط <span className="font-mono text-white/50">ZAI_API_KEY</span> فـ <span className="font-mono text-white/50">.env</span>.
            </p>
          </NeonCard>
          <NeonCard className="p-6 lg:col-span-2">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80">
              <Globe className="h-4 w-4 text-[#42c8ff]" /> خيارات المتصفح (Brows)
            </h3>
            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="text-sm font-semibold text-white">كارت Brows فلوحة القيادة</div>
                <div className="text-xs text-white/40">إظهار ولا إخفاء الكارت فالصفحة الرئيسية</div>
              </div>
              <button
                onClick={() => void saveSettings({ browsDashboard: !(settings.browsDashboard ?? true) })}
                className={`rounded-full px-4 py-1.5 text-xs font-bold uppercase ${(settings.browsDashboard ?? true) ? 'bg-[#42c8ff]/20 text-[#42c8ff]' : 'bg-white/10 text-white/40'}`}>
                {(settings.browsDashboard ?? true) ? 'ظاهر' : 'مخفي'}
              </button>
            </div>
            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="text-sm font-semibold text-white">كلمة البحث الافتراضية</div>
                <div className="text-xs text-white/40">كتعمر أوتوماتيك فمدير المتصفح</div>
              </div>
              <input type="text" defaultValue={settings.browsQuery ?? 'gta 6'}
                onBlur={(e) => void saveSettings({ browsQuery: e.target.value })}
                className="w-40 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:border-[#42c8ff] focus:outline-none" />
            </div>
          </NeonCard>
          <NeonCard className="p-6 lg:col-span-2">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80">
              <Cloud className="h-4 w-4 text-[#b967ff]" /> التخزين الخارجي — Filebase S3
            </h3>
            <div className="mb-4 grid gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">Access Key</div>
                <AutoSaveInput mono placeholder="من filebase.com → Access Keys"
                  value={settings.storageAccessKey ?? ''}
                  onSave={(v) => void saveSettings({ storageAccessKey: v })} />
              </div>
              <div>
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">Secret Key</div>
                <AutoSaveInput mono type="password" placeholder="السر ديال الـAccess Key"
                  value={settings.storageSecretKey ?? ''}
                  onSave={(v) => void saveSettings({ storageSecretKey: v })} />
              </div>
              <div>
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">Bucket</div>
                <AutoSaveInput mono placeholder="مثلاً gta6-vibes"
                  value={settings.storageBucket ?? ''}
                  onSave={(v) => void saveSettings({ storageBucket: v })} />
              </div>
              <div>
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">Endpoint (اختياري)</div>
                <AutoSaveInput mono placeholder="https://s3.filebase.com"
                  value={settings.storageEndpoint ?? ''}
                  onSave={(v) => void saveSettings({ storageEndpoint: v })} />
              </div>
            </div>
            <p className="text-xs leading-relaxed text-white/35">
              الكي كيتخزن فالسيرفر فقط و عمرو كيتعرض كامل — كيبان مغطي (••••) فالواجهة. إلا خليتي الحقل خاوي، السيرفر كيقرا من <span className="font-mono text-white/50">.env</span>. بعد الحفظ جرب الاتصال من تاب <b>التخزين السحابي</b>.
            </p>
          </NeonCard>
          <NeonCard className="p-6 lg:col-span-2">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80">
              <Youtube className="h-4 w-4 text-[#ff8c42]" /> ربط قناة يوتوب و النشر التلقائي
            </h3>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 px-4 py-3">
              <div>
                <div className="text-sm font-semibold text-white">حالة الربط</div>
                <div className="text-xs text-white/40">
                  {ytChannelInfo ? <span className="text-emerald-400">القناة مربوطة: {ytChannelInfo.title}</span> : 'مازال ماكاينش ربط — دخل بيانات OAuth و جرب الفحص'}
                </div>
              </div>
              <button onClick={() => void checkChannel()} disabled={ytChecking}
                className="flex items-center gap-2 rounded-lg border border-[#ff8c42]/50 px-4 py-2 text-xs font-bold uppercase tracking-wider text-[#ff8c42] disabled:opacity-40">
                {ytChecking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} جرب الاتصال
              </button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">Client ID</div>
                <AutoSaveInput mono placeholder="xxxx.apps.googleusercontent.com"
                  value={settings.ytClientId}
                  onSave={(v) => void saveSettings({ ytClientId: v })} />
              </div>
              <div>
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">Client Secret</div>
                <AutoSaveInput mono type="password" placeholder="GOCSPX-…"
                  value={settings.ytClientSecret}
                  onSave={(v) => void saveSettings({ ytClientSecret: v })} />
              </div>
              <div className="sm:col-span-2">
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">Refresh Token (scope: youtube.upload)</div>
                <AutoSaveInput mono type="password" placeholder="1//0g…"
                  value={settings.ytRefreshToken}
                  onSave={(v) => void saveSettings({ ytRefreshToken: v })} />
              </div>
              <div>
                <div className="mb-1 text-xs uppercase tracking-wider text-white/40">حالة الفيديوهات المنشورة</div>
                <select defaultValue={settings.ytPrivacy}
                  onChange={(e) => void saveSettings({ ytPrivacy: e.target.value as SettingsT['ytPrivacy'] })}
                  className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:outline-none">
                  <option value="public">عام (public)</option>
                  <option value="unlisted">غير مسجل (unlisted)</option>
                  <option value="private">خاص (private)</option>
                </select>
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-semibold text-white">النشر التلقائي</div>
                  <div className="text-xs text-white/40">نشر الـ Shorts بوحدو بعد التحليل — بلا انتظار الموافقة</div>
                </div>
                <button
                  onClick={() => void saveSettings({ ytAutoPublish: !settings.ytAutoPublish })}
                  className={`rounded-full px-4 py-1.5 text-xs font-bold uppercase ${settings.ytAutoPublish ? 'bg-[#ff8c42]/20 text-[#ff8c42]' : 'bg-white/10 text-white/40'}`}>
                  {settings.ytAutoPublish ? 'خدّام' : 'واقف'}
                </button>
              </div>
            </div>
            <p className="mt-4 text-xs leading-relaxed text-white/35">
              كيفاش تجيب المفاتيح: Google Cloud Console ← مشروع جديد ← تفعيل <span className="font-mono text-white/50">YouTube Data API v3</span> ← OAuth consent screen ← Client ID ديال Desktop ← و من بعد ولّد Refresh Token بالـ scope <span className="font-mono text-white/50">youtube.upload</span>. النشر كيستعمل حصة الـ uploads ديال قناتك.
            </p>
          </NeonCard>
        </div>
        <p className="text-xs text-white/35">التعديلات كيتسجلو تلقائياً. الإعدادات الجداد كتطبق على المعالجة الجاية.</p>
      </div>
    );
  }

  /* ─────────── layout ─────────── */

  return (
    <div className="min-h-screen bg-[#0a0714] text-white" dir="rtl">
      {/* GTA 6 sunset backdrop + neon glow */}
      <div
        className="pointer-events-none fixed inset-0 bg-cover bg-center opacity-30"
        style={{ backgroundImage: 'url(/gta6-bg.jpg)' }} />
      <div className="pointer-events-none fixed inset-0 bg-gradient-to-b from-[#0a0714]/75 via-[#0a0714]/60 to-[#0a0714]/85" />
      <div className="pointer-events-none fixed inset-0 opacity-40"
        style={{
          background:
            'radial-gradient(600px 300px at 15% 0%, rgba(185,103,255,0.16), transparent), radial-gradient(600px 300px at 85% 10%, rgba(255,45,120,0.14), transparent), radial-gradient(500px 260px at 50% 100%, rgba(255,140,66,0.10), transparent)',
        }} />

      {/* ── sticky glass header ── */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0a0714]/80 shadow-[0_8px_40px_rgba(0,0,0,0.35)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          {/* logo mark */}
          <Link href="/" className="flex shrink-0 items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#b967ff] via-[#ff2d78] to-[#ff8c42] font-black shadow-[0_0_24px_rgba(255,45,120,0.45)]">
              <span className="text-lg">6</span>
            </div>
            <div>
              <div className="bg-gradient-to-r from-[#ff5fa2] via-[#ff2d78] to-[#ff8c42] bg-clip-text text-sm font-black uppercase leading-tight tracking-[0.2em] text-transparent">
                GTA 6 VIBES AI
              </div>
              <div className="text-[10px] tracking-[0.3em] text-white/40">ستوديو الذكاء الاصطناعي</div>
            </div>
          </Link>

          {/* module nav */}
          <nav className="flex shrink-0 items-center gap-2">
            <Link href="/"
              className="rounded-full bg-gradient-to-r from-[#ff2d78] to-[#ff8c42] px-4 py-1.5 text-xs font-bold text-white shadow-[0_0_20px_rgba(255,45,120,0.35)]">
              الاستوديو
            </Link>
            <Link href="/romance"
              className="flex items-center gap-1.5 rounded-full border border-[#ff5fa2]/50 bg-[#ff2d78]/10 px-4 py-1.5 text-xs font-bold text-[#ff9cc0] transition hover:border-[#ff5fa2] hover:bg-[#ff2d78]/25 hover:text-white">
              <Heart className="h-3.5 w-3.5 fill-current" /> GTA VI ROMANCE 💗
            </Link>
            <Link href="/learning"
              className="flex items-center gap-1.5 rounded-full border border-[#b967ff]/50 bg-[#b967ff]/10 px-4 py-1.5 text-xs font-bold text-[#cfa0ff] transition hover:border-[#b967ff] hover:bg-[#b967ff]/25 hover:text-white">
              مهارة وتعلم 🎓
            </Link>
          </nav>

          {/* status indicators */}
          <div className="ml-auto flex items-center gap-2">
            <div className="hidden items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white/50 md:flex">
              <span className={`h-1.5 w-1.5 rounded-full ${stats ? 'animate-pulse bg-emerald-400' : 'bg-red-400'}`} />
              {stats ? 'السيرفر خدام' : 'ماكاينش اتصال'}
            </div>
            <div className="hidden items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white/50 lg:flex">
              <RefreshCw className={`h-3 w-3 shrink-0 ${bgBusy || stats?.pipelineBusy ? 'animate-spin text-[#ff8c42]' : ''}`} />
              {bgBusy || stats?.pipelineBusy ? 'خلفية خدامة' : 'المعالجة واقفة'}
            </div>
            <button onClick={() => setTermOpen((o) => !o)}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider transition ${termOpen ? 'border-[#ff2d78]/50 bg-[#ff2d78]/15 text-[#ff9cc0]' : 'border-white/10 bg-white/5 text-white/50 hover:text-white'}`}>
              <TerminalIcon className="h-3 w-3" /> الترمينال
            </button>
            <button
              onClick={killAll}
              disabled={killing}
              title="قتل كل العمليات فالخلفية: تحميل، معالجة، FFmpeg، yt-dlp، صيد"
              className="flex shrink-0 items-center gap-1.5 rounded-full border border-red-500/40 bg-gradient-to-r from-red-600/30 to-orange-600/25 px-3.5 py-1.5 text-[10px] font-black text-red-300 transition hover:from-red-600/50 hover:to-orange-600/40 hover:text-red-200 disabled:opacity-50">
              {killing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Skull className="h-3 w-3" />}
              <span className="hidden sm:inline">{killing ? 'كتقتل…' : 'قتل الكل ☠️'}</span>
              <span className="sm:hidden">☠️</span>
            </button>
          </div>
        </div>

        {/* section tabs */}
        <div className="mx-auto max-w-[1500px] px-4 sm:px-6">
          <nav className="flex gap-1.5 overflow-x-auto pb-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {SECTIONS.map((s) => {
              const active = section === s.id;
              return (
                <button
                  key={s.id} onClick={() => setSection(s.id)}
                  className={`flex shrink-0 items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'border-[#ff2d78]/60 bg-gradient-to-r from-[#ff2d78]/25 to-[#ff8c42]/15 text-white shadow-[0_0_14px_rgba(255,45,120,0.25)]'
                      : 'border-white/10 bg-white/5 text-white/50 hover:bg-white/10 hover:text-white'
                  }`}>
                  <s.icon className={`h-3.5 w-3.5 ${active ? 'text-[#ff5fa2]' : ''}`} />
                  {s.label}
                  {s.id === 'studio' && pendingClips.length > 0 && (
                    <span className="rounded-full bg-[#ff8c42] px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {pendingClips.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* main */}
      <main className="relative mx-auto min-h-[70vh] max-w-[1500px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <AnimatePresence mode="wait">
          <motion.div key={section} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.18 }}>
            {section === 'dashboard' && <DashboardSection />}
            {section === 'import' && <ImportSection />}
            {section === 'youtube' && <YouTubeImportSection />}
            {section === 'analysis' && <AnalysisSection />}
            {section === 'highlights' && <HighlightsSection />}
            {section === 'studio' && <ShortsStudioSection />}
            {section === 'export' && <ExportSection />}
            {section === 'hunter' && <HunterSection />}
            {section === 'schedule' && <ScheduleSection />}
            {section === 'storage' && <StorageSection />}
            {section === 'telegram' && <TelegramSection />}
            {section === 'brows' && <BrowsSection />}
            {section === 'settings' && <SettingsSection />}
          </motion.div>
        </AnimatePresence>
        <footer className="mt-10 border-t border-white/5 pt-4 pb-6 text-center text-[11px] text-white/25">
          GTA 6 Vibes AI Studio · FFmpeg + Z.ai GLM · عالج غير المادة اللي كتملكها ولا المرخصة ليك · والو ماينشر بلا موافقتك
        </footer>
      </main>

      {/* AI Terminal */}
      <AiTerminal open={termOpen} onToggle={() => setTermOpen((o) => !o)} />

      {/* toast */}
      <AnimatePresence>
        {toast && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            className={`fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-xl border px-5 py-3 text-sm font-semibold shadow-xl ${
              toast.kind === 'ok' ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-300' : 'border-red-500/40 bg-red-950/90 text-red-300'
            }`}>
            {toast.msg}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
