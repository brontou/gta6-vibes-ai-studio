'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Check, Clapperboard, Clock, ExternalLink, Heart, Loader2,
  RefreshCw, Settings2, Sparkles, Trash2, Youtube,
} from 'lucide-react';

/* ─────────────────────────── types ─────────────────────────── */

interface RomanceSettingsT {
  romanceEnabled: boolean;
  romanceKickChannels: string;
  romanceMaxShorts: number;
  romanceMinScore: number;
  romanceAutoPublish: boolean;
  romanceYtPrivacy: string;
  hunterDownloadMinutes: number;
}
interface RomanceChannelT { id: string; title: string; thumb: string; connected: boolean }
interface RomanceRunT {
  id: string; sourceUrl: string; title: string; channel: string;
  status: string; stage: string; message: string; videoId: string | null;
  published: number; log: string; createdAt: string; updatedAt: string;
}
interface RomanceClipT {
  id: string; videoId: string; startSec: number; endSec: number; path: string;
  thumbPath: string; title: string; description: string; hashtags: string;
  score: number; glmReason: string | null; status: string;
  youtubeId: string | null; publishedAt: string | null; scheduledAt: string | null;
  createdAt: string;
}
interface RomanceDataT {
  settings: RomanceSettingsT;
  connected: boolean;
  channel: RomanceChannelT;
  runs: RomanceRunT[];
  clips: RomanceClipT[];
  active: RomanceRunT | null;
  busy: boolean;
  ytDlp: string | null;
}
type TickResultT = { processed?: number; results?: { id: string; title?: string; ok: boolean; url?: string; error?: string }[] };

/* ─────────────────────── helpers ─────────────────────── */

/** Same storage-serving mechanism as the studio: /api/files/<path-inside-storage> */
function fileUrl(p: string): string {
  return `/api/files/${p.replace(/^.*storage\//, '').replace(/^\/+/, '')}`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return '';
  try { return new Date(iso).toLocaleString('fr-MA', { dateStyle: 'short', timeStyle: 'short' }); }
  catch { return iso; }
}

function fmtSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function romancePost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch('/api/romance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) throw new Error(String(d.error ?? 'فشل الطلب'));
  return d;
}

function parseRunLog(raw: string): { ts: string; msg: string }[] {
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(arr)) return [];
    return arr.map((x) => (typeof x === 'string' ? { ts: '', msg: x } : { ts: String(x.ts ?? ''), msg: String(x.msg ?? '') }));
  } catch { return []; }
}

const RUN_BADGE: Record<string, { label: string; cls: string }> = {
  running: { label: 'كيتحمل', cls: 'bg-[#ff5fa2]/20 text-[#ff9cc0]' },
  processing: { label: 'كيتحلل', cls: 'bg-[#b967ff]/20 text-[#d9b8ff]' },
  completed: { label: 'كمل ✅', cls: 'bg-emerald-500/20 text-emerald-300' },
  failed: { label: 'فشل', cls: 'bg-red-500/20 text-red-300' },
};

/* ─────────────────────── small UI bits ─────────────────────── */

function GlassCard({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-white/10 bg-white/5 shadow-[0_8px_40px_rgba(0,0,0,0.35)] backdrop-blur-md ${className}`}>
      {children}
    </div>
  );
}

function CardHead({ icon: Icon, title, hint, tone = 'rose' }: { icon: React.ElementType; title: string; hint?: string; tone?: 'rose' | 'violet' | 'peach' }) {
  const tones = {
    rose: 'bg-[#ff5fa2]/15 text-[#ff9cc0]',
    violet: 'bg-[#b967ff]/15 text-[#d9b8ff]',
    peach: 'bg-[#ff8c42]/15 text-[#ffc59b]',
  } as const;
  return (
    <div className="mb-4 flex items-center gap-2.5">
      <div className={`flex h-8 w-8 items-center justify-center rounded-lg ${tones[tone]}`}><Icon className="h-4 w-4" /></div>
      <div className="min-w-0">
        <h3 className="text-sm font-bold uppercase tracking-wider text-white/85">{title}</h3>
        {hint && <p className="truncate text-[11px] text-white/40">{hint}</p>}
      </div>
    </div>
  );
}

function LoveToggle({ on, label, desc, onChange, busy }: { on: boolean; label: string; desc?: string; onChange: (v: boolean) => void; busy?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 px-4 py-3">
      <div className="min-w-0">
        <div className="text-sm font-semibold text-white/85">{label}</div>
        {desc && <div className="text-[11px] text-white/40">{desc}</div>}
      </div>
      <button
        onClick={() => onChange(!on)} disabled={busy}
        className={`relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50 ${on ? 'bg-gradient-to-r from-[#ff5fa2] to-[#b967ff] shadow-[0_0_14px_rgba(255,95,162,0.5)]' : 'bg-white/10'}`}
        aria-pressed={on}>
        <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'right-1' : 'right-6'}`} />
      </button>
    </div>
  );
}

/** Romantic empty-state art — pure CSS (sunset, sun, synthwave grid, floating hearts). */
function RomanceEmptyArt() {
  const hearts = [
    { left: '12%', top: '22%', size: 18, delay: '0s', dur: '3.4s' },
    { left: '28%', top: '12%', size: 13, delay: '0.7s', dur: '4.1s' },
    { left: '66%', top: '16%', size: 15, delay: '1.3s', dur: '3.8s' },
    { left: '84%', top: '26%', size: 20, delay: '0.4s', dur: '4.5s' },
    { left: '48%', top: '8%', size: 12, delay: '1.9s', dur: '3.2s' },
  ];
  return (
    <div className="relative mt-6 overflow-hidden rounded-3xl border border-[#ff5fa2]/25 bg-[#190a24] px-6 py-14 text-center">
      {/* sunset sky */}
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_top,#120718_2%,rgba(255,45,120,0.16)_45%,rgba(185,103,255,0.28)_100%)]" />
      {/* sun */}
      <div className="pointer-events-none absolute left-1/2 top-14 h-24 w-24 -translate-x-1/2 rounded-full bg-[radial-gradient(circle,#ffb36b_0%,#ff5fa2_55%,rgba(255,45,120,0)_74%)] opacity-90" />
      {/* synthwave floor */}
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 h-28 opacity-35"
        style={{
          transform: 'perspective(280px) rotateX(48deg)',
          background:
            'repeating-linear-gradient(to right, rgba(255,95,162,0.55) 0 1px, transparent 1px 44px), repeating-linear-gradient(to bottom, rgba(185,103,255,0.5) 0 1px, transparent 1px 26px)',
        }} />
      {/* floating hearts */}
      {hearts.map((h, i) => (
        <span
          key={i}
          className="pointer-events-none absolute animate-bounce text-[#ff5fa2] drop-shadow-[0_0_10px_rgba(255,95,162,0.8)]"
          style={{ left: h.left, top: h.top, fontSize: h.size, animationDelay: h.delay, animationDuration: h.dur }}>
          ♥
        </span>
      ))}
      {/* content */}
      <div className="relative">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-3xl bg-gradient-to-br from-[#ff5fa2] to-[#b967ff] shadow-[0_0_40px_rgba(255,95,162,0.55)]">
          <Heart className="h-8 w-8 fill-white text-white" />
        </div>
        <h3 className="text-xl font-black tracking-wide text-white">مازال ماكاينش لحظات رومانسية 💔</h3>
        <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-white/60">
          <b className="text-[#ff9cc0]">GTA VI Romance</b> كيقلب على أحسن اللحظات الرومانسية فبثوث GTA 6 على Kick،
          كيحللهم بالذكاء الاصطناعي، كيقصهم Shorts 9:16 بالعلامة ديالو، وكينشرهم على
          <b className="text-[#d9b8ff]"> قناة يوتوب معزولة ديال الحب</b> — بوحدو تماماً.
        </p>
        <p className="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-white/40">
          بدا بحط قنوات Kick فالإعدادات ← دخل بيانات قناة يوتوب ← ومن بعد كبّر القلب: ابدأ القنص الرومانسي 💗
        </p>
      </div>
    </div>
  );
}

/* ─────────────────────────── page ─────────────────────────── */

export default function RomancePage() {
  const [data, setData] = useState<RomanceDataT | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [clipBusy, setClipBusy] = useState<string | null>(null);
  const [openLog, setOpenLog] = useState<string | null>(null);
  const [tickResult, setTickResult] = useState<TickResultT | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; title?: string; error?: string } | null>(null);
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);
  const [schedDrafts, setSchedDrafts] = useState<Record<string, string>>({});

  /* credentials form — write-only: we never receive the stored values back */
  const [creds, setCreds] = useState({ clientId: '', clientSecret: '', refreshToken: '' });
  const [privacy, setPrivacy] = useState('public');

  /* settings drafts (synced once from the server, then locally owned) */
  const [draft, setDraft] = useState<RomanceSettingsT | null>(null);
  const synced = useRef(false);

  const notify = (msg: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 4200);
  };

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/romance');
      if (!r.ok) return;
      const d = (await r.json()) as RomanceDataT;
      setData(d);
      if (!synced.current) {
        synced.current = true;
        setDraft(d.settings);
        setPrivacy(d.settings.romanceYtPrivacy || 'public');
      }
    } catch { /* server restart — ignore */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  /* auto-refresh every 5s while the romance engine is busy / a run is active */
  const engineBusy = !!data?.busy || !!data?.active;
  useEffect(() => {
    if (!engineBusy) return;
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [engineBusy, refresh]);

  /* ── actions ── */

  const saveCreds = async () => {
    setActionBusy('creds');
    try {
      const patch: Record<string, string> = { romanceYtPrivacy: privacy };
      if (creds.clientId.trim()) patch.romanceYtClientId = creds.clientId.trim();
      if (creds.clientSecret.trim()) patch.romanceYtClientSecret = creds.clientSecret.trim();
      if (creds.refreshToken.trim()) patch.romanceYtRefreshToken = creds.refreshToken.trim();
      const r = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setCreds({ clientId: '', clientSecret: '', refreshToken: '' });
      notify('بيانات قناة Romance تسجلو 💗');
      await refresh();
    } catch (e) {
      notify((e as Error).message || 'فشل تسجيل بيانات القناة', 'err');
    } finally { setActionBusy(null); }
  };

  const saveSettings = async (patch: Partial<RomanceSettingsT>, silent = false) => {
    setActionBusy('settings');
    try {
      const r = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (!silent) notify('إعدادات Romance تسجلو ✅');
      await refresh();
    } catch (e) {
      notify((e as Error).message || 'فشل تسجيل الإعدادات', 'err');
    } finally { setActionBusy(null); }
  };

  const runAction = async (key: string, body: Record<string, unknown>, okMsg?: string) => {
    setActionBusy(key);
    try {
      const d = await romancePost(body);
      if (okMsg) notify(okMsg);
      return d;
    } catch (e) {
      notify((e as Error).message, 'err');
      return null;
    } finally {
      setActionBusy(null);
      void refresh();
    }
  };

  const testChannel = async () => {
    setActionBusy('test');
    setTestResult(null);
    try {
      const d = await romancePost({ action: 'test-channel' });
      const ok = Boolean(d.ok);
      const ch = d.channel as { title?: string } | undefined;
      setTestResult({ ok, title: ch?.title, error: ok ? undefined : String(d.error ?? 'فشل الفحص') });
      notify(ok ? `القناة مربوطة: ${ch?.title ?? ''} 💗` : `فشل الفحص: ${String(d.error ?? '')}`, ok ? 'ok' : 'err');
    } catch (e) {
      setTestResult({ ok: false, error: (e as Error).message });
      notify((e as Error).message, 'err');
    } finally {
      setActionBusy(null);
      void refresh();
    }
  };

  const publishClip = async (c: RomanceClipT) => {
    setClipBusy(`publish-${c.id}`);
    try {
      const d = await romancePost({ action: 'publish', clipId: c.id });
      notify(`تنشر على قناة Romance ✅ ${String(d.url ?? '')}`);
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setClipBusy(null);
      void refresh();
    }
  };

  const scheduleClip = async (c: RomanceClipT) => {
    const at = schedDrafts[c.id];
    if (!at) { notify('اختار الوقت الأول', 'err'); return; }
    setClipBusy(`schedule-${c.id}`);
    try {
      await romancePost({ action: 'schedule', clipId: c.id, at: new Date(at).toISOString() });
      notify(`تجدول «${c.title || 'كليب رومانسي'}» 💗 — غادي يتنشر بوحدو`);
      setSchedDrafts((s) => ({ ...s, [c.id]: '' }));
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setClipBusy(null);
      void refresh();
    }
  };

  const cancelSchedule = async (id: string) => {
    setClipBusy(`cancel-${id}`);
    try {
      await romancePost({ action: 'cancel', clipId: id });
      notify('تلغات الجدولة');
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setClipBusy(null);
      void refresh();
    }
  };

  const deleteClip = async (id: string) => {
    if (!window.confirm('⚠️ متأكد بغيت تحيد هاد الكليب الرومانسي مع الملفات ديالو؟')) return;
    setClipBusy(`delete-${id}`);
    try {
      await romancePost({ action: 'delete', clipId: id });
      notify('الكليب تحيد 🗑️');
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setClipBusy(null);
      void refresh();
    }
  };

  const approveAll = async () => {
    setActionBusy('approve-all');
    try {
      const d = await romancePost({ action: 'approve-all' });
      notify(`قبول الكل ✅ — ${String(d.updated ?? 0)} كليب ولّاو approved`);
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setActionBusy(null);
      void refresh();
    }
  };

  const runTick = async () => {
    setActionBusy('tick');
    try {
      const d = await romancePost({ action: 'tick' });
      setTickResult(d as TickResultT);
      notify(`نشر المجدولين خدام — ${String(d.processed ?? 0)} مستحقين`);
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setActionBusy(null);
      void refresh();
    }
  };

  /* ── derived ── */

  const active = data?.active ?? null;
  const lastRun = data?.runs?.[0] ?? null;
  const shownRun = active ?? lastRun;
  const clips = data?.clips ?? [];
  const pendingCount = clips.filter((c) => c.status === 'pending' && !c.youtubeId).length;
  const publishedCount = clips.filter((c) => c.youtubeId).length;
  const scheduledCount = clips.filter((c) => c.scheduledAt && !c.youtubeId).length;
  const activeLog = shownRun ? parseRunLog(shownRun.log).slice(-12) : [];

  const toggleSetting = (key: 'romanceEnabled' | 'romanceAutoPublish', label: string) => {
    if (!draft) return;
    const nv = !draft[key];
    setDraft({ ...draft, [key]: nv });
    void saveSettings({ [key]: nv } as Partial<RomanceSettingsT>, true);
    notify(`${label}: ${nv ? 'شاعل 💗' : 'واقف'}`);
  };

  /* ── render ── */

  return (
    <div className="min-h-screen bg-[#120718] text-white" dir="rtl">
      {/* romantic synthwave backdrop */}
      <div className="pointer-events-none fixed inset-0 opacity-50"
        style={{
          background:
            'radial-gradient(700px 340px at 12% 0%, rgba(255,95,162,0.16), transparent), radial-gradient(700px 340px at 88% 8%, rgba(185,103,255,0.18), transparent), radial-gradient(560px 300px at 50% 105%, rgba(255,95,162,0.10), transparent)',
        }} />
      <div className="pointer-events-none fixed inset-0 opacity-[0.05]"
        style={{
          background:
            'repeating-linear-gradient(to right, #ff5fa2 0 1px, transparent 1px 90px), repeating-linear-gradient(to bottom, #b967ff 0 1px, transparent 1px 90px)',
        }} />

      {/* ── sticky glass header ── */}
      <header className="sticky top-0 z-40 border-b border-[#ff5fa2]/20 bg-[#120718]/80 shadow-[0_8px_40px_rgba(0,0,0,0.35)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          <Link href="/" className="flex shrink-0 items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#ff5fa2] to-[#b967ff] shadow-[0_0_26px_rgba(255,95,162,0.5)]">
              <Heart className="h-5 w-5 fill-white text-white" />
            </div>
            <div>
              <div className="bg-gradient-to-r from-[#ff9cc0] via-[#ff5fa2] to-[#b967ff] bg-clip-text text-sm font-black uppercase leading-tight tracking-[0.2em] text-transparent">
                GTA VI ROMANCE
              </div>
              <div className="text-[10px] tracking-[0.25em] text-white/40">الوحدة الرومانسية المعزولة 💗</div>
            </div>
          </Link>

          <nav className="flex shrink-0 items-center gap-2">
            <Link href="/"
              className="flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-4 py-1.5 text-xs font-bold text-white/60 transition hover:border-white/30 hover:text-white">
              ← الاستوديو
            </Link>
            <span className="rounded-full bg-gradient-to-r from-[#ff5fa2] to-[#b967ff] px-4 py-1.5 text-xs font-bold text-white shadow-[0_0_20px_rgba(255,95,162,0.4)]">
              الرومانسية 💗
            </span>
          </nav>

          <div className="ml-auto flex items-center gap-2">
            <div className="hidden items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white/50 sm:flex">
              <span className={`h-1.5 w-1.5 rounded-full ${data?.connected ? 'animate-pulse bg-emerald-400' : 'bg-amber-400'}`} />
              {data?.connected ? `القناة مربوطة${data.channel.title ? `: ${data.channel.title}` : ''}` : 'القناة ماشي مربوطة'}
            </div>
            <div className="hidden items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white/50 lg:flex">
              {engineBusy ? <><Loader2 className="h-3 w-3 animate-spin text-[#ff5fa2]" /> المحرك خدام</> : <><span className="h-1.5 w-1.5 rounded-full bg-white/30" /> المحرك واقف</>}
            </div>
            <button onClick={() => void refresh()} disabled={loading}
              className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white/50 transition hover:text-white disabled:opacity-40">
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} /> تحديث
            </button>
          </div>
        </div>
      </header>

      <main className="relative mx-auto max-w-[1500px] px-4 py-6 sm:px-6 lg:px-8">
        {/* ── hero strip ── */}
        <div className="relative mb-6 overflow-hidden rounded-3xl border border-[#ff5fa2]/25 bg-gradient-to-l from-[#b967ff]/25 via-[#ff5fa2]/15 to-transparent p-6 sm:p-8">
          <span className="pointer-events-none absolute left-6 top-4 text-2xl opacity-70">🌴</span>
          <span className="pointer-events-none absolute left-1/2 top-3 animate-pulse text-lg">✨</span>
          <span className="pointer-events-none absolute bottom-3 left-24 text-lg opacity-60">♥</span>
          <div className="relative flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-[0.3em] text-[#ff9cc0]">GTA VI ROMANCE MODULE</div>
              <h1 className="mt-1 text-2xl font-black tracking-wide text-white sm:text-3xl">
                مصنع اللحظات الرومانسية 💗
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/55">
                قناص رومانسي معزول: كيقلب على بثوث GTA 6 ديال القنوات الرومانسية، كيحلل اللحظات بالـ GLM،
                كيقص Shorts عموديين، وكينشرهم على قناة يوتوب خاصة — كلشي منفصل على الستوديو الرئيسي.
              </p>
            </div>
            <div className="flex gap-3">
              {[
                { label: 'كليبات', value: clips.length, tone: 'text-[#ff9cc0]' },
                { label: 'فانتظار', value: pendingCount, tone: 'text-[#ffc59b]' },
                { label: 'مجدولين', value: scheduledCount, tone: 'text-[#d9b8ff]' },
                { label: 'منشورين', value: publishedCount, tone: 'text-emerald-300' },
              ].map((s) => (
                <div key={s.label} className="rounded-2xl border border-white/10 bg-black/30 px-4 py-3 text-center backdrop-blur">
                  <div className={`text-xl font-black ${s.tone}`}>{s.value}</div>
                  <div className="mt-0.5 text-[10px] uppercase tracking-wider text-white/40">{s.label}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {loading ? (
          <GlassCard className="p-10 text-center"><Loader2 className="mx-auto h-6 w-6 animate-spin text-[#ff9cc0]" /></GlassCard>
        ) : (
          <div className="grid gap-5 lg:grid-cols-3">

            {/* ── 1. CHANNEL CONNECTION CARD ── */}
            <GlassCard className="p-5 lg:col-span-2">
              <CardHead icon={Youtube} title="قناة يوتوب ديال Romance" hint="OAuth مستقل تماماً على قناة الستوديو الرئيسية" tone="rose" />
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                <div className="flex items-center gap-3">
                  {data?.connected ? (
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15"><Check className="h-5 w-5 text-emerald-400" /></span>
                  ) : (
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15"><Heart className="h-5 w-5 text-amber-400" /></span>
                  )}
                  <div>
                    <div className="text-sm font-bold text-white">
                      {data?.connected ? (data.channel.title || 'القناة مربوطة (تحقق منها بالفحص)') : 'القناة ماشي مربوطة بعد'}
                    </div>
                    <div className="text-xs text-white/45">
                      {data?.connected ? 'واجدة للنشر 💗' : 'دخل Client ID / Secret / Refresh Token ديال قناة الحب'}
                    </div>
                  </div>
                </div>
                <button onClick={() => void testChannel()} disabled={actionBusy === 'test'}
                  className="flex items-center gap-2 rounded-lg border border-[#ff5fa2]/50 px-4 py-2 text-xs font-bold uppercase tracking-wider text-[#ff9cc0] transition hover:bg-[#ff5fa2]/10 disabled:opacity-40">
                  {actionBusy === 'test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} فحص القناة
                </button>
              </div>

              {testResult && (
                <div className={`mb-4 rounded-xl border px-4 py-2.5 text-xs ${testResult.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300'}`}>
                  {testResult.ok ? `✅ الفحص نجح — القناة: ${testResult.title ?? 'مربوطة'}` : `❌ ${testResult.error}`}
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-white/45">Client ID</span>
                  <input type="password" value={creds.clientId} onChange={(e) => setCreds({ ...creds, clientId: e.target.value })}
                    placeholder="xxxx.apps.googleusercontent.com" dir="ltr"
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 font-mono text-xs text-white placeholder:text-white/25 focus:border-[#ff5fa2] focus:outline-none" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-white/45">Client Secret</span>
                  <input type="password" value={creds.clientSecret} onChange={(e) => setCreds({ ...creds, clientSecret: e.target.value })}
                    placeholder="GOCSPX-…" dir="ltr"
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 font-mono text-xs text-white placeholder:text-white/25 focus:border-[#ff5fa2] focus:outline-none" />
                </label>
                <label className="block sm:col-span-2">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-white/45">Refresh Token (scope: youtube.upload)</span>
                  <input type="password" value={creds.refreshToken} onChange={(e) => setCreds({ ...creds, refreshToken: e.target.value })}
                    placeholder="1//0g…" dir="ltr"
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 font-mono text-xs text-white placeholder:text-white/25 focus:border-[#ff5fa2] focus:outline-none" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-white/45">حالة الفيديوهات المنشورة</span>
                  <select value={privacy} onChange={(e) => setPrivacy(e.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:border-[#ff5fa2] focus:outline-none">
                    <option value="public">عام (public)</option>
                    <option value="unlisted">غير مسجل (unlisted)</option>
                    <option value="private">خاص (private)</option>
                  </select>
                </label>
                <div className="flex items-end">
                  <button onClick={() => void saveCreds()} disabled={actionBusy === 'creds'}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#ff5fa2] to-[#b967ff] px-5 py-2.5 text-xs font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(255,95,162,0.35)] transition hover:opacity-90 disabled:opacity-40">
                    {actionBusy === 'creds' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Heart className="h-3.5 w-3.5 fill-current" />} حفظ بيانات القناة
                  </button>
                </div>
              </div>
              <p className="mt-3 text-[11px] leading-relaxed text-white/35">
                🔐 المفاتيح كيتسجلو فالسيرفر فقط وعمرو كيرجعو للواجهة — خلي الحقل خاوي إلا مابغيتش تبدلو.
              </p>
            </GlassCard>

            {/* ── 2. SETTINGS CARD ── */}
            <GlassCard className="p-5">
              <CardHead icon={Settings2} title="إعدادات Romance" hint="قنوات الكنص، الحدود، والنشر التلقائي" tone="violet" />
              {draft ? (
                <div className="space-y-3">
                  <LoveToggle on={draft.romanceEnabled} label="المحرك الرومانسي" desc="شعّلو باش يخدم فلوب القنص" busy={actionBusy === 'settings'}
                    onChange={() => toggleSetting('romanceEnabled', 'المحرك الرومانسي')} />
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-white/45">قنوات Kick للقنص (بالفاصلة)</span>
                    <input value={draft.romanceKickChannels} onChange={(e) => setDraft({ ...draft, romanceKickChannels: e.target.value })}
                      placeholder="channel1, channel2" dir="ltr"
                      className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-white/25 focus:border-[#b967ff] focus:outline-none" />
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-white/45">أقصى Shorts فالتحليل</span>
                      <input type="number" min={1} max={10} value={draft.romanceMaxShorts}
                        onChange={(e) => setDraft({ ...draft, romanceMaxShorts: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })}
                        className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:border-[#b967ff] focus:outline-none" dir="ltr" />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-white/45">أول شحال من دقيقة كيحمل</span>
                      <input type="number" min={2} max={30} value={draft.hunterDownloadMinutes}
                        onChange={(e) => setDraft({ ...draft, hunterDownloadMinutes: Math.max(2, Math.min(30, Number(e.target.value) || 2)) })}
                        className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white focus:border-[#b967ff] focus:outline-none" dir="ltr" />
                    </label>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/30 px-4 py-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-white/45">أدنى نقطة رومانسية</span>
                      <span className="rounded-full bg-gradient-to-r from-[#ff5fa2] to-[#b967ff] px-2.5 py-0.5 text-[11px] font-black text-white">{draft.romanceMinScore}%</span>
                    </div>
                    <input type="range" min={0} max={100} value={draft.romanceMinScore}
                      onChange={(e) => setDraft({ ...draft, romanceMinScore: Number(e.target.value) })}
                      className="w-full accent-[#ff5fa2]" dir="ltr" />
                    <div className="mt-1 flex justify-between text-[10px] text-white/30" dir="ltr"><span>0</span><span>50</span><span>100</span></div>
                  </div>
                  <LoveToggle on={draft.romanceAutoPublish} label="النشر التلقائي بعد التحليل" desc="إلا وقفات، الكليبات كيتسنّاو موافقتك" busy={actionBusy === 'settings'}
                    onChange={() => toggleSetting('romanceAutoPublish', 'النشر التلقائي')} />
                  <button onClick={() => draft && void saveSettings({
                    romanceKickChannels: draft.romanceKickChannels,
                    romanceMaxShorts: draft.romanceMaxShorts,
                    romanceMinScore: draft.romanceMinScore,
                    hunterDownloadMinutes: draft.hunterDownloadMinutes,
                  })} disabled={actionBusy === 'settings'}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#b967ff] to-[#ff5fa2] px-5 py-2.5 text-xs font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(185,103,255,0.35)] transition hover:opacity-90 disabled:opacity-40">
                    {actionBusy === 'settings' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} حفظ الإعدادات
                  </button>
                </div>
              ) : (
                <Loader2 className="h-5 w-5 animate-spin text-white/30" />
              )}
            </GlassCard>

            {/* ── 3. HUNT CARD ── */}
            <GlassCard className="p-5 lg:col-span-2">
              <CardHead icon={Sparkles} title="القنص الرومانسي" hint="جيب جديد VOD من قنوات Kick ← حلل ← قص ← نشر" tone="peach" />
              <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => void runAction('hunt', { action: 'hunt-now' }, '💗 القنص الرومانسي بدات — تبّع السجل هنا')}
                  disabled={actionBusy === 'hunt' || engineBusy}
                  className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#ff5fa2] to-[#b967ff] px-5 py-3 text-sm font-black tracking-wide text-white shadow-[0_0_26px_rgba(255,95,162,0.45)] transition hover:opacity-90 disabled:opacity-40">
                  {actionBusy === 'hunt' || engineBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Heart className="h-4 w-4 fill-current" />}
                  ابدأ القنص الرومانسي 💗
                </button>
                <button onClick={() => void runTick()} disabled={actionBusy === 'tick'}
                  className="flex items-center gap-2 rounded-xl border border-[#b967ff]/50 px-4 py-3 text-xs font-bold uppercase tracking-wider text-[#d9b8ff] transition hover:bg-[#b967ff]/10 disabled:opacity-40">
                  {actionBusy === 'tick' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clock className="h-3.5 w-3.5" />} نشر المجدولين
                </button>
                <span className={`rounded-full px-3 py-1 text-[10px] font-bold ${data?.ytDlp ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}`}>
                  yt-dlp {data?.ytDlp ? `v${data.ytDlp}` : 'ماشي موجود'}
                </span>
              </div>

              {tickResult && (
                <div className="mt-3 space-y-1 rounded-xl border border-white/10 bg-black/30 p-3 font-mono text-[11px]" dir="rtl">
                  <div className="text-white/45">نتيجة tick: {tickResult.processed ?? 0} كليب معالجين</div>
                  {(tickResult.results ?? []).map((r, i) => (
                    <div key={i} className={r.ok ? 'text-emerald-400' : 'text-red-300'}>
                      {r.ok ? `✅ ${r.title ?? ''} ${r.url ?? ''}` : `❌ ${r.title ?? ''}: ${r.error ?? ''}`}
                    </div>
                  ))}
                </div>
              )}

              {/* active / last run — sticky panel */}
              {shownRun && (
                <div className={`mt-4 space-y-2.5 rounded-2xl border p-4 ${engineBusy ? 'border-[#ff5fa2]/45 bg-[#ff5fa2]/5 shadow-[0_0_30px_rgba(255,95,162,0.12)]' : 'border-white/10 bg-black/20'}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-bold text-white">
                      {engineBusy ? (
                        <><Loader2 className="h-4 w-4 animate-spin text-[#ff5fa2]" /> دورة خدامة — {
                          shownRun.stage === 'search' ? 'كنقلب على لحظة حب…'
                            : shownRun.stage === 'download' ? 'كنحمل البث…'
                              : shownRun.stage === 'pipeline' ? 'كنحلل وكنقص 💗'
                                : shownRun.stage === 'done' ? 'كملنا ✅' : 'كنكملو…'
                        }</>
                      ) : (
                        <><Heart className="h-4 w-4 text-white/40" /> آخر دورة رومانسية</>
                      )}
                    </div>
                    <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-black uppercase ${RUN_BADGE[shownRun.status]?.cls ?? 'bg-white/10 text-white/50'}`}>
                      {RUN_BADGE[shownRun.status]?.label ?? shownRun.status}
                    </span>
                  </div>
                  <div className="text-xs text-white/60">{shownRun.message || `على: ${shownRun.title}`}</div>
                  {shownRun.title && shownRun.status !== 'failed' && (
                    <div className="text-[11px] text-white/40">🎬 {shownRun.title.slice(0, 80)} {shownRun.channel && `· Kick/${shownRun.channel}`}</div>
                  )}
                  {shownRun.published > 0 && (
                    <div className="text-[11px] text-emerald-400">✅ {shownRun.published} لحظة تنشرات على قناة Romance</div>
                  )}
                  {activeLog.length > 0 && (
                    <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg bg-black/45 p-2.5 font-mono text-[10px] leading-relaxed" dir="auto">
                      {activeLog.map((l, i) => (
                        <div key={i} className="text-white/55">
                          {l.ts && <span className="text-white/25">[{new Date(l.ts).toLocaleTimeString('fr-MA')}]</span>} {l.msg}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </GlassCard>

            {/* ── RUNS HISTORY ── */}
            <GlassCard className="p-5">
              <CardHead icon={Clapperboard} title="سجل الدورات" hint={`${data?.runs?.length ?? 0} دورة رومانسية`} tone="violet" />
              {(data?.runs?.length ?? 0) === 0 ? (
                <p className="py-4 text-center text-sm text-white/40">مازال ماكاينش دورات — كبّر القلب وابدأ أول قنص 💗</p>
              ) : (
                <div className="max-h-80 space-y-2 overflow-y-auto pl-1">
                  {data!.runs.map((r) => {
                    const lines = parseRunLog(r.log);
                    return (
                      <div key={r.id} className="rounded-xl border border-white/5 bg-black/30 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <a href={r.sourceUrl || '#'} target="_blank" rel="noreferrer"
                              className="block truncate text-xs font-bold text-white hover:text-[#ff9cc0]">{r.title || 'دورة بلا نتيجة'}</a>
                            <div className="text-[10px] text-white/40">{r.channel && `Kick/${r.channel} · `}{fmtDate(r.createdAt)}</div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${RUN_BADGE[r.status]?.cls ?? 'bg-white/10 text-white/50'}`}>
                              {RUN_BADGE[r.status]?.label ?? r.status}
                            </span>
                            {r.published > 0 && <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-400">{r.published} ♥</span>}
                            <button onClick={() => setOpenLog(openLog === r.id ? null : r.id)}
                              className="rounded bg-white/5 px-2 py-1 text-[10px] font-bold text-white/50 hover:text-white">السجل</button>
                          </div>
                        </div>
                        {openLog === r.id && (
                          <div className="mt-2 max-h-36 space-y-1 overflow-y-auto rounded bg-black/50 p-2 font-mono text-[10px] leading-relaxed" dir="auto">
                            {lines.length === 0 && <div className="text-white/30">السجل خاوي</div>}
                            {lines.map((l, i) => (
                              <div key={i} className="text-white/55">{l.ts && <span className="text-white/25">[{new Date(l.ts).toLocaleTimeString('fr-MA')}]</span>} {l.msg}</div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </GlassCard>

            {/* ── 4. CLIPS GRID ── */}
            <div className="lg:col-span-3">
              <GlassCard className="p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <CardHead icon={Heart} title="الكليبات الرومانسية" hint="عاين، برمج، ولا انشر على قناة الحب" tone="rose" />
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => void approveAll()} disabled={actionBusy === 'approve-all' || pendingCount === 0}
                      className="flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-4 py-1.5 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-40">
                      {actionBusy === 'approve-all' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      قبول الكل ({pendingCount})
                    </button>
                    <button onClick={() => void runTick()} disabled={actionBusy === 'tick' || scheduledCount === 0}
                      className="flex items-center gap-1.5 rounded-full border border-[#b967ff]/40 bg-[#b967ff]/10 px-4 py-1.5 text-xs font-bold text-[#d9b8ff] transition hover:bg-[#b967ff]/20 disabled:opacity-40">
                      {actionBusy === 'tick' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clock className="h-3.5 w-3.5" />}
                      نشر المجدولين ({scheduledCount})
                    </button>
                  </div>
                </div>

                {clips.length === 0 ? (
                  <RomanceEmptyArt />
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                    {clips.map((c, i) => {
                      const tags: string[] = (() => { try { return JSON.parse(c.hashtags || '[]'); } catch { return []; } })();
                      const published = !!c.youtubeId;
                      return (
                        <motion.div key={c.id} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.04, 0.4) }}
                          className="overflow-hidden rounded-2xl border border-white/10 bg-black/30 transition hover:border-[#ff5fa2]/45 hover:shadow-[0_0_30px_rgba(255,95,162,0.12)]">
                          <div className="relative aspect-[9/13] w-full bg-black">
                            {c.thumbPath ? (
                              <img src={fileUrl(c.thumbPath)} alt={c.title || 'Romance clip'} className="h-full w-full object-cover" loading="lazy" />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-3xl">💗</div>
                            )}
                            {/* score badge */}
                            <span className="absolute right-2 top-2 rounded-full bg-gradient-to-r from-[#ff5fa2] to-[#b967ff] px-2.5 py-1 text-[11px] font-black text-white shadow-[0_0_12px_rgba(255,95,162,0.5)]">
                              💗 {Math.round(c.score)}%
                            </span>
                            {/* status chip */}
                            <span className={`absolute left-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-black backdrop-blur ${
                              published ? 'bg-emerald-500/25 text-emerald-300'
                                : c.status === 'approved' ? 'bg-[#b967ff]/30 text-[#e3ccff]'
                                  : 'bg-amber-500/25 text-amber-200'
                            }`}>
                              {published ? 'منشور ✓' : c.status === 'approved' ? 'مصادق' : 'فانتظار'}
                            </span>
                            {c.scheduledAt && !published && (
                              <span className="absolute bottom-2 left-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-bold text-[#ffc59b] backdrop-blur">
                                ⏰ {fmtDate(c.scheduledAt)}
                              </span>
                            )}
                            <span className="absolute bottom-2 right-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-bold text-white/80 backdrop-blur" dir="ltr">
                              {fmtSec(c.startSec)} → {fmtSec(c.endSec)}
                            </span>
                          </div>
                          <div className="space-y-2.5 p-3.5">
                            <div className="line-clamp-2 text-sm font-bold leading-snug text-white">{c.title || 'لحظة رومانسية من GTA 6 💗'}</div>
                            {c.description && <p className="line-clamp-2 text-[11px] leading-relaxed text-white/45">{c.description}</p>}
                            <div className="flex flex-wrap gap-1">
                              {tags.slice(0, 5).map((h) => (
                                <span key={h} className="rounded bg-[#ff5fa2]/10 px-1.5 py-0.5 text-[10px] text-[#ff9cc0]">{h}</span>
                              ))}
                            </div>
                            {c.glmReason && <p className="line-clamp-2 text-[10px] italic leading-relaxed text-[#d9b8ff]/70">“{c.glmReason}”</p>}

                            {/* actions */}
                            <div className="space-y-2 pt-1">
                              {published ? (
                                <a href={`https://youtube.com/shorts/${c.youtubeId}`} target="_blank" rel="noreferrer"
                                  className="flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500/15 px-3 py-2 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/25">
                                  <ExternalLink className="h-3.5 w-3.5" /> شوفها ف يوتوب
                                </a>
                              ) : (
                                <div className="flex gap-2">
                                  <button onClick={() => void publishClip(c)} disabled={clipBusy === `publish-${c.id}`}
                                    className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-gradient-to-r from-[#ff5fa2] to-[#b967ff] px-2 py-2 text-xs font-bold text-white shadow-[0_0_16px_rgba(255,95,162,0.3)] disabled:opacity-40">
                                    {clipBusy === `publish-${c.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Youtube className="h-3.5 w-3.5" />} نشر دابا
                                  </button>
                                  {c.scheduledAt && (
                                    <button onClick={() => void cancelSchedule(c.id)} disabled={clipBusy === `cancel-${c.id}`}
                                      className="rounded-lg border border-amber-500/40 px-2.5 py-2 text-[10px] font-bold text-amber-300 transition hover:bg-amber-500/10 disabled:opacity-40">
                                      {clipBusy === `cancel-${c.id}` ? <Loader2 className="h-3 w-3 animate-spin" /> : 'إلغاء البرمجة'}
                                    </button>
                                  )}
                                </div>
                              )}
                              {!published && (
                                <div className="flex gap-2">
                                  <input type="datetime-local" value={schedDrafts[c.id] ?? ''}
                                    onChange={(e) => setSchedDrafts((s) => ({ ...s, [c.id]: e.target.value }))}
                                    className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-2 py-1.5 text-[11px] text-white focus:border-[#ff5fa2] focus:outline-none"
                                    style={{ colorScheme: 'dark' }} dir="ltr" />
                                  <button onClick={() => void scheduleClip(c)} disabled={clipBusy === `schedule-${c.id}` || !schedDrafts[c.id]}
                                    className="flex shrink-0 items-center gap-1 rounded-lg border border-[#b967ff]/50 px-2.5 py-1.5 text-[11px] font-bold text-[#d9b8ff] transition hover:bg-[#b967ff]/10 disabled:opacity-40">
                                    {clipBusy === `schedule-${c.id}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <Clock className="h-3 w-3" />} برمجة
                                  </button>
                                </div>
                              )}
                              <div className="flex items-center justify-between border-t border-white/5 pt-2">
                                <span className="text-[10px] uppercase tracking-wider text-white/30">{published ? `youtube.com/shorts/${c.youtubeId}` : fmtDate(c.createdAt)}</span>
                                <button onClick={() => void deleteClip(c.id)} disabled={clipBusy === `delete-${c.id}`}
                                  className="rounded-md bg-red-500/10 p-1.5 text-red-400 transition hover:bg-red-500/20 disabled:opacity-30" title="حيد الكليب">
                                  {clipBusy === `delete-${c.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                                </button>
                              </div>
                            </div>
                          </div>
                        </motion.div>
                      );
                    })}
                  </div>
                )}
              </GlassCard>
            </div>

            {/* ── footer note ── */}
            <p className="pb-6 text-center text-[11px] text-white/30 lg:col-span-3">
              GTA VI ROMANCE 💗 · وحدة معزولة: قناة، اعدادات، ودورة قنص ديالها — كتحترم نفس قواعد الملكية الفكرية ·
              النشر كيتم غير لقناة Romance · <Link href="/" className="text-[#ff9cc0] hover:text-white">رجع للاستوديو ←</Link>
            </p>
          </div>
        )}
      </main>

      {/* toast */}
      <AnimatePresence>
        {toast && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            className={`fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-xl border px-5 py-3 text-sm font-semibold shadow-[0_0_30px_rgba(255,95,162,0.2)] ${
              toast.kind === 'ok' ? 'border-[#ff5fa2]/50 bg-[#2a0f1e]/95 text-[#ffb3cd]' : 'border-red-500/40 bg-red-950/90 text-red-300'
            }`}>
            {toast.msg}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
