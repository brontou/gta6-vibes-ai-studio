'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  BrainCircuit, BookOpen, ExternalLink, GraduationCap, Loader2,
  Plus, RefreshCw, Sparkles, Star, Trash2, Wand2,
} from 'lucide-react';

/* ─────────────────────────── types ─────────────────────────── */

interface LearningSourceT { url: string; title: string; host: string; engine: string }
interface NoteT {
  id: string; topic: string; lesson: string; howToApply: string;
  quality: number; source: LearningSourceT; createdAt: string;
}
interface LogT {
  id: string; at: string; topic: string; query: string; sourcesRead: number;
  notesAdded: number; engines: string[]; ok: boolean; error?: string;
}
interface TopicT { key: string; name: string; icon: string; goal: string; queries: string[]; noteCount: number }
interface StateT {
  stats: { notes: number; sources: number; topics: number; sessions: number; golden: number; updatedAt?: string };
  topics: TopicT[];
  notes: NoteT[];
  log: LogT[];
  skill: { path: string; exists: boolean; updatedAt?: string; content?: string };
}
interface ReaT { cliAvailable: boolean; chromiumPath?: string; version?: string }

/* ─────────────────────── helpers ─────────────────────── */

function Stars({ q }: { q: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" title={`جودة ${q}/5`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i} className={`h-3 w-3 ${i < q ? 'fill-[#ffc861] text-[#ffc861]' : 'text-white/20'}`} />
      ))}
    </span>
  );
}

function SkillMarkdown({ md }: { md: string }) {
  // lightweight renderer: headings, lists, quotes, bold, links, table rows
  const out: JSX.Element[] = [];
  const lines = md.split('\n');
  let key = 0;
  const renderInline = (s: string) =>
    s
      .split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|`[^`]+`)/g)
      .filter(Boolean)
      .map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**'))
          return <strong key={i} className="text-white">{part.slice(2, -2)}</strong>;
        if (part.startsWith('`') && part.endsWith('`'))
          return <code key={i} className="rounded bg-black/40 px-1 font-mono text-[11px] text-[#3ef2d0]">{part.slice(1, -1)}</code>;
        const link = part.match(/\[([^\]]+)\]\(([^)]+)\)/);
        if (link)
          return (
            <a key={i} href={link[2]} target="_blank" rel="noreferrer"
              className="text-[#3ef2d0] underline decoration-dotted hover:text-white">{link[1]}</a>
          );
        return <span key={i}>{part}</span>;
      });
  for (const raw of lines) {
    const l = raw.trimEnd();
    if (!l.trim()) continue;
    if (l.startsWith('| ')) {
      out.push(
        <div key={key++} className="border-b border-white/5 py-0.5 font-mono text-[11px] text-white/60">{renderInline(l)}</div>
      );
      continue;
    }
    if (l.startsWith('> ')) {
      out.push(
        <blockquote key={key++} className="my-2 border-r-2 border-[#b967ff]/60 pr-3 text-xs italic text-white/70">
          {renderInline(l.slice(2))}
        </blockquote>
      );
      continue;
    }
    if (l.startsWith('### ')) {
      out.push(
        <h4 key={key++} className="mt-3 flex items-start gap-2 text-sm font-bold leading-relaxed text-[#ffd9ec]">
          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-gradient-to-r from-[#b967ff] to-[#ff2d78]" />
          {renderInline(l.slice(4))}
        </h4>
      );
      continue;
    }
    if (l.startsWith('## ')) {
      out.push(
        <h3 key={key++} className="mb-1 mt-5 bg-gradient-to-r from-[#b967ff] via-[#ff2d78] to-[#ff8c42] bg-clip-text text-base font-black text-transparent">
          {renderInline(l.slice(3))}
        </h3>
      );
      continue;
    }
    if (l.startsWith('# ')) {
      out.push(
        <h2 key={key++} className="mb-2 text-xl font-black text-white">{renderInline(l.slice(2))}</h2>
      );
      continue;
    }
    if (l.startsWith('- ')) {
      out.push(
        <div key={key++} className="flex items-start gap-2 py-0.5 text-xs leading-relaxed text-white/75">
          <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#3ef2d0]" />
          <span>{renderInline(l.slice(2))}</span>
        </div>
      );
      continue;
    }
    if (/^\d+\.\s/.test(l)) {
      out.push(
        <div key={key++} className="flex items-start gap-2 py-0.5 text-xs leading-relaxed text-white/75">
          <span className="shrink-0 font-bold text-[#ff8c42]">{l.match(/^\d+/)?.[0]}.</span>
          <span>{renderInline(l.replace(/^\d+\.\s/, ''))}</span>
        </div>
      );
      continue;
    }
    out.push(
      <p key={key++} className="py-0.5 text-xs leading-relaxed text-white/70">{renderInline(l)}</p>
    );
  }
  return <div className="space-y-0.5">{out}</div>;
}

/* ─────────────────────────── page ─────────────────────────── */

export default function LearningPage() {
  const [state, setState] = useState<StateT | null>(null);
  const [rea, setRea] = useState<ReaT | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyTopic, setBusyTopic] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [showSkill, setShowSkill] = useState(true);
  const [filter, setFilter] = useState<string>('all');
  const [manualOpen, setManualOpen] = useState(false);
  const [manual, setManual] = useState({ topic: 'mindset', lesson: '', howToApply: '', url: '', quality: 4 });

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/learning', { cache: 'no-store' });
      const j = await res.json();
      if (j.ok) { setState(j.state); setRea(j.rea); }
    } catch { /* keep old state */ }
    setLoading(false);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 6000);
  };

  const research = async (topicKey: string, query?: string) => {
    setBusyTopic(topicKey);
    try {
      const res = await fetch('/api/learning', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'research', topic: topicKey, ...(query ? { query } : {}), sources: 3 }),
      });
      const j = await res.json();
      if (j.ok) {
        const r = j.result;
        flash(r.ok
          ? `✅ ${r.notesAdded} درس جديد من ${r.sourcesRead} مصادر (${r.enginesUsed.join(' + ')}) — SKILL.md تحدث`
          : `⚠️ ما تعلمنا والو من هاد الموضوع — ${r.errors?.[0] ?? 'جرّب سؤال آخر'}`);
      } else flash(`❌ ${j.error ?? 'فشل البحث'}`);
    } catch (e) {
      flash(`❌ ${e instanceof Error ? e.message.slice(0, 120) : 'شبكة'}`);
    }
    setBusyTopic(null);
    void refresh();
  };

  const sweepAll = async () => {
    setSweeping(true);
    try {
      const res = await fetch('/api/learning', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'research-all' }),
      });
      const j = await res.json();
      if (j.ok) flash(`🎓 دورة شاملة: ${j.researched} موضوع تعلمو — حدث SKILL.md`);
    } catch { flash('❌ فشل الدورة الشاملة'); }
    setSweeping(false);
    void refresh();
  };

  const recompile = async () => {
    try {
      await fetch('/api/learning', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'digest' }),
      });
      flash('📘 SKILL.md تجمّع من جديد');
    } catch { flash('❌ فشل التجميع'); }
    void refresh();
  };

  const addNote = async () => {
    if (!manual.lesson.trim()) return;
    try {
      const res = await fetch('/api/learning', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'note', ...manual }),
      });
      const j = await res.json();
      if (j.ok) { flash('✍️ تسجل الدرس اليدوي'); setManual({ topic: 'mindset', lesson: '', howToApply: '', url: '', quality: 4 }); setManualOpen(false); }
      else flash(`❌ ${j.error}`);
    } catch { flash('❌ فشل الحفظ'); }
    void refresh();
  };

  const delNote = async (id: string) => {
    try {
      await fetch('/api/learning', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete-note', id }),
      });
      void refresh();
    } catch { /* ignore */ }
  };

  const s = state?.stats;
  const shownNotes = filter === 'all' ? (state?.notes ?? []) : (state?.notes ?? []).filter((n) => n.topic === filter);
  const topicName = (k: string) => state?.topics.find((t) => t.key === k)?.name ?? k;

  return (
    <div className="min-h-screen bg-[#120a18] text-white" dir="rtl">
      {/* bg glows */}
      <div className="pointer-events-none fixed inset-0" style={{
        background:
          'radial-gradient(700px 340px at 12% 0%, rgba(185,103,255,0.16), transparent), radial-gradient(700px 340px at 88% 8%, rgba(255,45,120,0.15), transparent), radial-gradient(560px 300px at 50% 105%, rgba(255,140,66,0.10), transparent)',
      }} />
      <div className="pointer-events-none fixed inset-0 opacity-[0.05]" style={{
        background:
          'repeating-linear-gradient(to right, #b967ff 0 1px, transparent 1px 90px), repeating-linear-gradient(to bottom, #ff2d78 0 1px, transparent 1px 90px)',
      }} />

      {/* ── sticky glass header ── */}
      <header className="sticky top-0 z-40 border-b border-[#b967ff]/20 bg-[#120a18]/80 shadow-[0_8px_40px_rgba(0,0,0,0.35)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          <Link href="/" className="flex shrink-0 items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#b967ff] via-[#ff2d78] to-[#ff8c42] shadow-[0_0_26px_rgba(185,103,255,0.5)]">
              <GraduationCap className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="bg-gradient-to-r from-[#b967ff] via-[#ff2d78] to-[#ff8c42] bg-clip-text text-sm font-black uppercase leading-tight tracking-[0.2em] text-transparent">
                SKILL &amp; LEARN
              </div>
              <div className="text-[10px] tracking-[0.25em] text-white/40">مهارة وتعلم — محرك REA البحثي 🎓</div>
            </div>
          </Link>

          <nav className="flex shrink-0 items-center gap-2">
            <Link href="/"
              className="flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-4 py-1.5 text-xs font-bold text-white/60 transition hover:border-white/30 hover:text-white">
              ← الاستوديو
            </Link>
            <Link href="/romance"
              className="flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-4 py-1.5 text-xs font-bold text-white/60 transition hover:border-white/30 hover:text-white">
              رومانسية 💗
            </Link>
            <span className="rounded-full bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-4 py-1.5 text-xs font-bold text-white shadow-[0_0_20px_rgba(185,103,255,0.4)]">
              مهارة وتعلم 🎓
            </span>
          </nav>

          <div className="ml-auto flex items-center gap-2">
            <div className="hidden items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white/50 md:flex" title={rea?.chromiumPath}>
              <BrainCircuit className={`h-3 w-3 ${rea?.cliAvailable ? 'text-[#3ef2d0]' : 'text-red-400'}`} />
              REA {rea?.version ?? ''} {rea?.cliAvailable ? 'خدام' : 'ماشي خدام'}
            </div>
            <button onClick={() => void refresh()} disabled={loading}
              className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white/50 transition hover:text-white disabled:opacity-40">
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} /> تحديث
            </button>
          </div>
        </div>
      </header>

      <main className="relative mx-auto max-w-[1500px] px-4 py-6 sm:px-6 lg:px-8">
        {/* ── hero + stats ── */}
        <div className="relative mb-6 overflow-hidden rounded-3xl border border-[#b967ff]/25 bg-gradient-to-l from-[#b967ff]/25 via-[#ff2d78]/12 to-transparent p-6 sm:p-8">
          <span className="pointer-events-none absolute left-8 top-4 text-2xl opacity-70">🎓</span>
          <span className="pointer-events-none absolute left-1/3 bottom-3 text-lg opacity-60">📚</span>
          <div className="relative flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-black sm:text-2xl">
                الاستديو كيتعلم 🧠 — <span className="bg-gradient-to-r from-[#b967ff] to-[#ff8c42] bg-clip-text text-transparent">محرك البحث REA + GLM</span>
              </h1>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-white/60">
                كل موضوع من منهج الاحتراف: بحث بالمقالات ← REA كيصور الصفحة بدليل Evidence بمتصفح حقيقي ← GLM كيخلاص
                لدروس بالدارجة ← كيتسجلو فـ <code className="rounded bg-black/40 px-1 font-mono text-[10px] text-[#3ef2d0]">skills/creator-learning/SKILL.md</code> وكيتعرضو هنا.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button onClick={() => void sweepAll()} disabled={sweeping || Boolean(busyTopic)}
                className="flex items-center gap-2 rounded-full bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-5 py-2.5 text-xs font-black text-white shadow-[0_0_24px_rgba(255,45,120,0.45)] transition hover:opacity-90 disabled:opacity-40">
                {sweeping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {sweeping ? 'كيتعلم… دورة شاملة' : 'دورة تعلم شاملة 🎓'}
              </button>
              <button onClick={() => setManualOpen((o) => !o)}
                className="flex items-center gap-2 rounded-full border border-[#3ef2d0]/40 bg-[#3ef2d0]/10 px-4 py-2.5 text-xs font-bold text-[#3ef2d0] transition hover:bg-[#3ef2d0]/20">
                <Plus className="h-4 w-4" /> زيد درس يدوي
              </button>
            </div>
          </div>

          {/* manual note form */}
          {manualOpen && (
            <div className="relative mt-4 grid gap-2 rounded-2xl border border-white/10 bg-black/30 p-4 sm:grid-cols-2">
              <select value={manual.topic} onChange={(e) => setManual({ ...manual, topic: e.target.value })}
                className="rounded-lg border border-white/10 bg-black/50 px-3 py-2 text-xs">
                {(state?.topics ?? []).map((t) => <option key={t.key} value={t.key}>{t.icon} {t.name}</option>)}
              </select>
              <input value={manual.url} onChange={(e) => setManual({ ...manual, url: e.target.value })}
                placeholder="رابط المصدر (اختياري)"
                className="rounded-lg border border-white/10 bg-black/50 px-3 py-2 text-xs" dir="ltr" />
              <textarea value={manual.lesson} onChange={(e) => setManual({ ...manual, lesson: e.target.value })}
                placeholder="الدرس اللي تعلمتيه…" rows={2}
                className="rounded-lg border border-white/10 bg-black/50 px-3 py-2 text-xs sm:col-span-2" />
              <input value={manual.howToApply} onChange={(e) => setManual({ ...manual, howToApply: e.target.value })}
                placeholder="كيفاش نطبقوه فالاستديو؟ (اختياري)"
                className="rounded-lg border border-white/10 bg-black/50 px-3 py-2 text-xs sm:col-span-2" />
              <div className="flex items-center gap-3 sm:col-span-2">
                <span className="text-[10px] text-white/50">الجودة:</span>
                <input type="range" min={1} max={5} value={manual.quality} onChange={(e) => setManual({ ...manual, quality: Number(e.target.value) })} className="w-32" />
                <Stars q={manual.quality} />
                <button onClick={() => void addNote()} disabled={!manual.lesson.trim()}
                  className="mr-auto rounded-full bg-gradient-to-r from-[#3ef2d0] to-[#2bd4a8] px-5 py-2 text-xs font-black text-black disabled:opacity-40">
                  سجل الدرس ✍️
                </button>
              </div>
            </div>
          )}

          {/* stats chips */}
          <div className="relative mt-4 flex flex-wrap gap-2">
            {[
              { label: 'دروس مسجلة', v: s?.notes ?? '–', color: 'text-[#b967ff]' },
              { label: 'مصادر قريتها', v: s?.sources ?? '–', color: 'text-[#3ef2d0]' },
              { label: 'مواضيع مغطاة', v: `${s?.topics ?? 0}/${state?.topics.length ?? 9}`, color: 'text-[#ff8c42]' },
              { label: 'قواعد ذهبية ⭐5', v: s?.golden ?? '–', color: 'text-[#ffc861]' },
              { label: 'جلسات تعلم', v: s?.sessions ?? '–', color: 'text-[#ff2d78]' },
            ].map((c) => (
              <div key={c.label} className="rounded-xl border border-white/10 bg-black/30 px-3.5 py-2">
                <div className={`text-lg font-black ${c.color}`}>{c.v}</div>
                <div className="text-[10px] text-white/50">{c.label}</div>
              </div>
            ))}
            {s?.updatedAt && (
              <div className="flex items-center rounded-xl border border-white/10 bg-black/30 px-3.5 py-2 text-[10px] text-white/50">
                آخر تحديث: {new Date(s.updatedAt).toLocaleString('ar-MA', { dateStyle: 'short', timeStyle: 'short' })}
              </div>
            )}
          </div>
        </div>

        {toast && (
          <div className="mb-4 rounded-xl border border-[#3ef2d0]/40 bg-[#3ef2d0]/10 px-4 py-2.5 text-xs font-bold text-[#3ef2d0]">
            {toast}
          </div>
        )}

        {/* ── topics grid ── */}
        <section className="mb-6">
          <h2 className="mb-3 flex items-center gap-2 text-base font-black">
            <BookOpen className="h-4 w-4 text-[#b967ff]" /> منهج الاحتراف — كليك على موضوع باش الاستديو يبحث ويتعلم
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(state?.topics ?? []).map((t) => (
              <div key={t.key} className={`group rounded-2xl border p-4 transition ${t.noteCount > 0 ? 'border-[#b967ff]/30 bg-gradient-to-br from-[#b967ff]/10 to-transparent' : 'border-white/10 bg-black/30'} hover:border-[#ff2d78]/50`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-xl">{t.icon}</span>
                    <div>
                      <div className="text-sm font-black">{t.name}</div>
                      <div className="text-[10px] text-white/50">{t.goal}</div>
                    </div>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${t.noteCount > 0 ? 'bg-[#b967ff]/25 text-[#cfa0ff]' : 'bg-white/10 text-white/40'}`}>
                    {t.noteCount} درس
                  </span>
                </div>
                <div className="mt-2 space-y-0.5">
                  {t.queries.slice(0, 1).map((q) => (
                    <div key={q} className="truncate font-mono text-[10px] text-white/35" dir="ltr" title={q}>🔍 {q}</div>
                  ))}
                </div>
                <div className="mt-3 flex gap-2">
                  <button onClick={() => void research(t.key)} disabled={Boolean(busyTopic) || sweeping}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-[#b967ff] to-[#ff2d78] px-3 py-1.5 text-[11px] font-black text-white transition hover:opacity-90 disabled:opacity-40">
                    {busyTopic === t.key ? <><Loader2 className="h-3 w-3 animate-spin" /> كيقرا ويحلل…</> : <><Wand2 className="h-3 w-3" /> ابحث وتعلم</>}
                  </button>
                  <button onClick={() => setFilter(t.key)}
                    className="rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-bold text-white/60 transition hover:text-white">
                    شوف الدروس
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* ── SKILL.md viewer ── */}
        <section className="mb-6">
          <div onClick={() => setShowSkill((o) => !o)} role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') setShowSkill((o) => !o); }}
            className="mb-3 flex w-full cursor-pointer items-center justify-between rounded-2xl border border-[#ffc861]/30 bg-gradient-to-l from-[#ffc861]/10 to-transparent px-5 py-3 text-left transition hover:border-[#ffc861]/60">
            <span className="flex items-center gap-2 text-base font-black">
              📘 ملف المهارة SKILL.md
              <span className="rounded-full bg-black/40 px-2 py-0.5 text-[10px] font-bold text-white/60">skills/creator-learning/SKILL.md</span>
            </span>
            <span className="flex items-center gap-2">
              <button onClick={(e) => { e.stopPropagation(); void recompile(); }}
                className="rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[10px] font-bold text-white/70 hover:text-white">
                <RefreshCw className="ml-1 inline h-3 w-3" /> جمّع من جديد
              </button>
              <span className="text-xs text-white/50">{showSkill ? '▾' : '▴'}</span>
            </span>
          </div>
          {showSkill && (
            <div className="max-h-[560px] overflow-y-auto rounded-2xl border border-white/10 bg-black/40 p-5">
              {state?.skill.content
                ? <SkillMarkdown md={state.skill.content} />
                : <div className="py-6 text-center text-xs text-white/40">ما زال SKILL.md ما كاينش — شغّل «ابحث وتعلم» فأي موضوع فوق.</div>}
            </div>
          )}
        </section>

        {/* ── notes browser ── */}
        <section className="mb-6">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-black">
              <BrainCircuit className="h-4 w-4 text-[#3ef2d0]" /> بنك الدروس ({shownNotes.length})
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <button onClick={() => setFilter('all')}
                className={`rounded-full px-3 py-1 text-[10px] font-bold transition ${filter === 'all' ? 'bg-gradient-to-r from-[#b967ff] to-[#ff2d78] text-white' : 'border border-white/10 bg-white/5 text-white/50 hover:text-white'}`}>
                الكل
              </button>
              {(state?.topics ?? []).filter((t) => t.noteCount > 0).map((t) => (
                <button key={t.key} onClick={() => setFilter(t.key)}
                  className={`rounded-full px-3 py-1 text-[10px] font-bold transition ${filter === t.key ? 'bg-gradient-to-r from-[#b967ff] to-[#ff2d78] text-white' : 'border border-white/10 bg-white/5 text-white/50 hover:text-white'}`}>
                  {t.icon} {t.name} ({t.noteCount})
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {shownNotes.map((n) => (
              <div key={n.id} className="group relative rounded-2xl border border-white/10 bg-black/30 p-4 transition hover:border-[#b967ff]/50">
                <div className="flex items-start justify-between gap-2">
                  <span className="rounded-full bg-[#b967ff]/20 px-2 py-0.5 text-[10px] font-bold text-[#cfa0ff]">{topicName(n.topic)}</span>
                  <span className="flex items-center gap-2">
                    <span className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-bold ${n.source.engine === 'rea' ? 'bg-[#3ef2d0]/15 text-[#3ef2d0]' : n.source.engine === 'manual' ? 'bg-white/10 text-white/50' : 'bg-[#ff8c42]/15 text-[#ff8c42]'}`}>
                      {n.source.engine}
                    </span>
                    <button onClick={() => void delNote(n.id)}
                      className="text-white/25 transition hover:text-red-400" title="حيد الدرس">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </span>
                </div>
                <p className="mt-2 text-sm font-bold leading-relaxed text-[#ffd9ec]">{n.lesson}</p>
                {n.howToApply && (
                  <p className="mt-1.5 border-r-2 border-[#3ef2d0]/50 pr-2 text-xs leading-relaxed text-white/70">
                    <span className="font-black text-[#3ef2d0]">التطبيق: </span>{n.howToApply}
                  </p>
                )}
                <div className="mt-2.5 flex items-center justify-between">
                  <Stars q={n.quality} />
                  {n.source.url.startsWith('http') ? (
                    <a href={n.source.url} target="_blank" rel="noreferrer"
                      className="flex items-center gap-1 text-[10px] font-bold text-white/40 hover:text-[#3ef2d0]" dir="ltr">
                      {n.source.host} <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-[10px] text-white/30">{n.source.host}</span>
                  )}
                </div>
                <div className="mt-1 text-[9px] text-white/25">{n.createdAt.slice(0, 10)}</div>
              </div>
            ))}
            {!shownNotes.length && (
              <div className="col-span-full rounded-2xl border border-dashed border-white/15 py-10 text-center text-xs text-white/40">
                {filter === 'all' ? 'ما زال ما كاينش دروس — كليك «دورة تعلم شاملة» فوق.' : 'هاد الموضوع ما عندوش دروس بعد — جرّب «ابحث وتعلم».'}
              </div>
            )}
          </div>
        </section>

        {/* ── session log ── */}
        <section className="mb-10">
          <h2 className="mb-3 text-base font-black">📜 سجل جلسات التعلم</h2>
          <div className="overflow-hidden rounded-2xl border border-white/10 bg-black/30">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[10px] uppercase tracking-wider text-white/40">
                  <th className="px-3 py-2 text-right">التوقيت</th>
                  <th className="px-3 py-2 text-right">الموضوع</th>
                  <th className="px-3 py-2 text-right">السؤال</th>
                  <th className="px-3 py-2 text-center">مصادر</th>
                  <th className="px-3 py-2 text-center">دروس</th>
                  <th className="px-3 py-2 text-center">المحرك</th>
                  <th className="px-3 py-2 text-right">الحالة</th>
                </tr>
              </thead>
              <tbody>
                {(state?.log ?? []).map((l) => (
                  <tr key={l.id} className="border-b border-white/5 last:border-0">
                    <td className="px-3 py-2 font-mono text-[10px] text-white/50" dir="ltr">{l.at.slice(0, 16).replace('T', ' ')}</td>
                    <td className="px-3 py-2 font-bold">{topicName(l.topic)}</td>
                    <td className="max-w-[220px] truncate px-3 py-2 text-white/60" dir="ltr" title={l.query}>{l.query}</td>
                    <td className="px-3 py-2 text-center">{l.sourcesRead}</td>
                    <td className="px-3 py-2 text-center font-black text-[#3ef2d0]">+{l.notesAdded}</td>
                    <td className="px-3 py-2 text-center">
                      <span className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-bold ${l.engines.includes('rea') ? 'bg-[#3ef2d0]/15 text-[#3ef2d0]' : 'bg-[#ff8c42]/15 text-[#ff8c42]'}`}>
                        {l.engines.join('+') || '—'}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {l.ok
                        ? <span className="text-[#3ef2d0]">✅ توصلنا</span>
                        : <span className="text-red-400" title={l.error}>❌ {l.error?.slice(0, 60) ?? 'فشل'}</span>}
                    </td>
                  </tr>
                ))}
                {!(state?.log ?? []).length && (
                  <tr><td colSpan={7} className="py-6 text-center text-white/40">ما زال ما كاينش جلسات.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/5 py-4 text-center text-[10px] text-white/30">
        GTA 6 Vibes AI Studio — محرك التعلم: REA {rea?.version ?? ''} (Reverse Engineer Anything) + z-ai web_search + GLM
      </footer>
    </div>
  );
}
