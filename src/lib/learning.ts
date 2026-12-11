/**
 * Learning engine — "مهارة وتعلم"
 *
 * Pipeline per topic:
 *   1. web_search (z-ai function) finds articles about professional content creation
 *   2. REA captures each article page as browser Evidence (real Chromium visit)
 *      → falls back to z-ai page_reader when REA can't reach the page
 *   3. GLM distills lessons (Arabic) + how-to-apply-in-this-studio + quality 1-5
 *   4. Notes persist to data/learning/notes.json and the whole knowledge base
 *      is compiled into skills/creator-learning/SKILL.md (visible in the UI)
 */
import fs from "fs";
import path from "path";
import ZAI from "z-ai-web-dev-sdk";
import { reaCapturePage } from "./rea";
import { parseJsonBlock } from "./glm";
import { getSettings } from "./settings";

const LEARNING_DIR = "/home/z/my-project/data/learning";
const NOTES_FILE = path.join(LEARNING_DIR, "notes.json");
const SHOTS_DIR = path.join(LEARNING_DIR, "screenshots");
const SKILL_DIR = "/home/z/my-project/skills/creator-learning";
const SKILL_FILE = path.join(SKILL_DIR, "SKILL.md");

export interface LearningSource {
  url: string;
  title: string;
  host: string;
  engine: string; // "rea" | "page_reader"
}

export interface LearningNote {
  id: string;
  topic: string;
  lesson: string;
  howToApply: string;
  quality: number; // 1-5
  source: LearningSource;
  createdAt: string;
}

export interface LearningLog {
  id: string;
  at: string;
  topic: string;
  query: string;
  sourcesRead: number;
  notesAdded: number;
  engines: string[];
  ok: boolean;
  error?: string;
  detail?: string;
}

interface LearningStore {
  notes: LearningNote[];
  log: LearningLog[];
  updatedAt: string;
}

export interface LearningTopic {
  key: string;
  name: string;
  icon: string;
  goal: string;
  queries: string[];
}

/** Curated curriculum: what a professional content creator must master. */
export const LEARNING_TOPICS: LearningTopic[] = [
  {
    key: "hooks-titles",
    name: "الهوك والعناوين",
    icon: "🎣",
    goal: "أول 3 ثواني و60 حرفاً يحسمو كلشي",
    queries: [
      "how to write viral YouTube Shorts hooks first 3 seconds",
      "YouTube Shorts title writing best practices",
    ],
  },
  {
    key: "retention",
    name: "الاحتفاظ بالمشاهد",
    icon: "📉",
    goal: "retention curve كي يبقى عالي — الخوارزمية كتدفع",
    queries: [
      "YouTube Shorts retention structure techniques",
      "how to improve video retention short form",
    ],
  },
  {
    key: "storytelling",
    name: "سرد القصة",
    icon: "📖",
    goal: "كل كليب قصة صغيرة: setup → tension → payoff",
    queries: [
      "short form video storytelling framework",
      "storytelling techniques viral videos",
    ],
  },
  {
    key: "packaging",
    name: "الباكجينج",
    icon: "🖼️",
    goal: "عنوان + thumbnail = CTR",
    queries: [
      "thumbnail title packaging YouTube CTR psychology",
      "video packaging curiosity gap creators",
    ],
  },
  {
    key: "consistency",
    name: "الانتظام والجدولة",
    icon: "🗓️",
    goal: "النشر المنتظم كيّدرب الخوارزمية والجمهور",
    queries: [
      "content creation consistency posting schedule growth",
      "how often to post YouTube Shorts best schedule",
    ],
  },
  {
    key: "algorithm",
    name: "خوارزمية Shorts",
    icon: "🧠",
    goal: "شنو كيقيس يوتيوب باش يمد الكليب",
    queries: [
      "YouTube Shorts algorithm how it works ranking signals",
      "YouTube Shorts algorithm explained viewed vs swiped",
    ],
  },
  {
    key: "copywriting",
    name: "الصياغة والتمنطق",
    icon: "✍️",
    goal: "كتابة واضحة، جملة وحدة فكرة، بلا حشو",
    queries: [
      "clear writing principles communicate ideas simply",
      "copywriting basics clarity brevity",
    ],
  },
  {
    key: "analytics",
    name: "قراءة الأرقام",
    icon: "📊",
    goal: "المقاييس اللي كتقول واش نصلح",
    queries: [
      "YouTube analytics metrics creators should track",
      "YouTube Studio analytics guide impressions CTR",
    ],
  },
  {
    key: "mindset",
    name: "عقلية المحترف",
    icon: "🚀",
    goal: "عادات وصنافة المحترفين فالمحتوى",
    queries: [
      "habits of successful content creators professional",
      "professional creator workflow systems daily habits",
    ],
  },
];

function loadStore(): LearningStore {
  try {
    const raw = fs.readFileSync(NOTES_FILE, "utf8");
    const s = JSON.parse(raw) as LearningStore;
    if (!Array.isArray(s.notes)) s.notes = [];
    if (!Array.isArray(s.log)) s.log = [];
    return s;
  } catch {
    return { notes: [], log: [], updatedAt: new Date().toISOString() };
  }
}

function saveStore(s: LearningStore) {
  fs.mkdirSync(LEARNING_DIR, { recursive: true });
  s.updatedAt = new Date().toISOString();
  fs.writeFileSync(NOTES_FILE, JSON.stringify(s, null, 2));
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 40);
  }
}

/* ── z-ai helpers ─────────────────────────────────────────── */

let zaiInstance: Awaited<ReturnType<typeof ZAI.create>> | null = null;
async function zai() {
  if (!zaiInstance) zaiInstance = await ZAI.create();
  return zaiInstance;
}

async function webSearch(query: string, num = 10): Promise<Array<{ url: string; name: string; snippet: string; host_name: string }>> {
  const z = await zai();
  try {
    const res = (await z.functions.invoke("web_search", { query, num })) as Array<{
      url: string;
      name: string;
      snippet: string;
      host_name: string;
    }>;
    return Array.isArray(res) ? res : [];
  } catch {
    return [];
  }
}

async function pageReaderFallback(url: string): Promise<{ title?: string; text?: string } | null> {
  try {
    const z = await zai();
    const res = (await z.functions.invoke("page_reader", { url })) as {
      code?: number;
      data?: { html?: string; title?: string };
    };
    const html = res?.data?.html ?? "";
    if (!html || html.length < 300) return null;
    // quick tag strip (reuse REA's clean approach inline, small version)
    let t = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/[ \t]+/g, " ")
      .trim();
    if (t.length < 300) return null;
    return { title: res?.data?.title, text: t };
  } catch {
    return null;
  }
}

const DISTILL_SYSTEM = `You are the learning engine of an automated YouTube Shorts studio ("GTA 6 Vibes AI Studio").
The studio: takes livestream VODs (GTA RP / GTA 6 gameplay), finds highlight moments with AI, cuts vertical 1080x1920 clips, writes Arabic metadata, publishes to YouTube Shorts channels (@GTA6VibesShort main + Romanci romantic channel).

You receive ONE article's readable text about content creation. Distill it into practical lessons.
Rules:
- Write LESSONS and HOW_TO_APPLY in Moroccan Darija mixed with Arabic, short and concrete (1-2 sentences each).
- Each lesson must be an actionable rule, not generic fluff ("نشر بانتظام" bad; "نشر 1-3 كليبات/يوم فأوقات ثابتة باش يتعلم الجمهور موعدك" good).
- howToApply: how THIS studio's pipeline should change (title rules, scheduler, romance hunter, metadata, etc).
- quality: 1-5 how valuable the lesson is for this studio.
- Extract 2-5 lessons maximum. Ignore ads, navigation, boilerplate.
- If the text is unusable (blocked page, cookie wall, too thin), return lessons: [] with reason.
Return STRICT JSON: {"lessons":[{"lesson":"...","howToApply":"...","quality":3}],"reason":"..."}`;

interface DistillResult {
  lessons: Array<{ lesson: string; howToApply: string; quality: number }>;
  reason?: string;
}

async function distillArticle(topic: LearningTopic, title: string, url: string, text: string, modelName: string): Promise<DistillResult> {
  const z = await zai();
  const clipped = text.slice(0, 14000);
  const user = `TOPIC: ${topic.name} — goal: ${topic.goal}
ARTICLE TITLE: ${title}
URL: ${url}
ARTICLE TEXT:
${clipped}

Distill the lessons now as strict JSON.`;
  try {
    const res = await z.chat.completions.create({
      model: modelName,
      messages: [
        { role: "system", content: DISTILL_SYSTEM },
        { role: "user", content: user },
      ],
      temperature: 0.3,
      max_tokens: 1200,
    });
    const raw = res?.choices?.[0]?.message?.content ?? "";
    const parsed = parseJsonBlock<DistillResult>(raw);
    if (!parsed || !Array.isArray(parsed.lessons)) return { lessons: [], reason: "GLM returned unparseable JSON" };
    return parsed;
  } catch (e) {
    return { lessons: [], reason: e instanceof Error ? e.message.slice(0, 200) : "GLM error" };
  }
}

async function textModelName(): Promise<string> {
  try {
    const settings = await getSettings();
    return settings.glmTextModel || "glm-4.6";
  } catch {
    return "glm-4.6";
  }
}

/* ── main research flow ───────────────────────────────────── */

export interface ResearchResult {
  ok: boolean;
  topic: string;
  query: string;
  sourcesRead: number;
  notesAdded: number;
  enginesUsed: string[];
  errors: string[];
  skillFileUpdated: boolean;
}

const BAD_HOSTS = ["youtube.com", "youtu.be", "x.com", "twitter.com", "facebook.com", "instagram.com", "tiktok.com"];

export async function researchTopic(
  topicKey: string,
  opts: { query?: string; sources?: number } = {}
): Promise<ResearchResult> {
  const topic = LEARNING_TOPICS.find((t) => t.key === topicKey) ?? LEARNING_TOPICS[0];
  const query = opts.query?.trim() || topic.queries[0];
  const want = Math.min(Math.max(opts.sources ?? 3, 1), 5);
  const errors: string[] = [];
  const enginesUsed = new Set<string>();
  let sourcesRead = 0;
  let notesAdded = 0;

  // 1) search
  const results = await webSearch(query, 10);
  const seenHosts = new Set<string>();
  const picked: Array<{ url: string; name: string }> = [];
  for (const r of results) {
    const u = r.url;
    if (!/^https?:\/\//i.test(u)) continue;
    const host = hostOf(u);
    if (BAD_HOSTS.some((b) => host === b || host.endsWith("." + b))) continue;
    if (seenHosts.has(host)) continue; // one article per host = diversity
    seenHosts.add(host);
    picked.push({ url: u, name: r.name });
    if (picked.length >= want + 2) break; // read a couple extra in case some fail
  }

  // 2) capture + distill each article
  const store = loadStore();
  for (const src of picked.slice(0, want + 1)) {
    if (notesAdded >= want) break;
    let text: string | undefined;
    let title: string = src.name;
    let engine = "";
    let finalUrl = src.url;

    const cap = await reaCapturePage(src.url, {
      settleMs: 2500,
      timeoutMs: 115000,
      saveScreenshotTo: path.join(SHOTS_DIR, `${topic.key}-${Date.now()}.png`),
    });
    if (cap.ok && cap.text && cap.text.length > 500) {
      text = cap.text;
      if (cap.title) title = cap.title;
      if (cap.finalUrl) finalUrl = cap.finalUrl;
      engine = "rea";
    } else {
      if (cap.error) errors.push(`REA ${hostOf(src.url)}: ${cap.error.slice(0, 120)}`);
      const pr = await pageReaderFallback(src.url);
      if (pr?.text && pr.text.length > 500) {
        text = pr.text;
        if (pr.title) title = pr.title;
        engine = "page_reader";
      } else {
        errors.push(`page_reader ${hostOf(src.url)}: no usable text`);
        continue;
      }
    }
    enginesUsed.add(engine);
    sourcesRead++;

    const dist = await distillArticle(topic, title, finalUrl, text, await textModelName());
    if (!dist.lessons.length) {
      errors.push(`GLM ${hostOf(src.url)}: ${dist.reason ?? "no lessons"}`);
      continue;
    }
    // replace previous notes from the same source URL (fresh knowledge wins)
    store.notes = store.notes.filter((n) => n.source.url !== finalUrl && n.source.url !== src.url);
    for (const l of dist.lessons.slice(0, 5)) {
      if (!l.lesson?.trim()) continue;
      store.notes.push({
        id: uid("note"),
        topic: topic.key,
        lesson: l.lesson.trim().slice(0, 500),
        howToApply: (l.howToApply ?? "").trim().slice(0, 500),
        quality: Math.min(Math.max(Number(l.quality) || 3, 1), 5),
        source: { url: finalUrl, title: title.slice(0, 200), host: hostOf(finalUrl), engine },
        createdAt: new Date().toISOString(),
      });
      notesAdded++;
    }
  }

  const ok = sourcesRead > 0 && notesAdded > 0;
  store.log.unshift({
    id: uid("log"),
    at: new Date().toISOString(),
    topic: topic.key,
    query,
    sourcesRead,
    notesAdded,
    engines: [...enginesUsed],
    ok,
    ...(errors.length ? { error: errors.join(" | ").slice(0, 500) } : {}),
  });
  store.log = store.log.slice(0, 100);
  saveStore(store);

  // 3) recompile the skill file after every session
  let skillFileUpdated = false;
  try {
    digestSkillFile();
    skillFileUpdated = true;
  } catch {
    /* keep going */
  }

  return {
    ok,
    topic: topic.key,
    query,
    sourcesRead,
    notesAdded,
    enginesUsed: [...enginesUsed],
    errors,
    skillFileUpdated,
  };
}

/* ── SKILL.md compilation ─────────────────────────────────── */

export function digestSkillFile(): { path: string; notes: number; topics: number } {
  const store = loadStore();
  fs.mkdirSync(SKILL_DIR, { recursive: true });
  const byTopic = new Map<string, LearningNote[]>();
  for (const n of store.notes) {
    const arr = byTopic.get(n.topic) ?? [];
    arr.push(n);
    byTopic.set(n.topic, arr);
  }
  const now = new Date();
  const lines: string[] = [];
  lines.push("# مهارة صانع المحتوى المحترف — معرفة الاستديو المتراكمة");
  lines.push("");
  lines.push(`> مُولَّد تلقائياً داخل GTA 6 Vibes AI Studio — آخر تحديث: ${now.toISOString()}`);
  lines.push("");
  lines.push("**كيف كتوصلنا لهاد المعرفة؟**");
  lines.push("");
  lines.push("1. `web_search` (z-ai) كيقلب على مقالات احترافية في صناعة المحتوى لكل موضوع من المنهج.");
  lines.push("2. **REA** (Reverse Engineer Anything) كيصور الصفحة بمتصفح Chromium حقيقي وكيستخرج الدوم والأكسسوبيليتي كدليل Evidence.");
  lines.push("3. GLM كيخلاص المقال لدروس عملية بالدارجة + كيفاش نطبقوهم فهاد الاستديو بالذات.");
  lines.push("4. الدروس كيتسجلو هنا ويتعرضو فصفحة **مهارة وتعلم** داخل الاستديو.");
  lines.push("");
  lines.push("## فهرس المواضيع");
  lines.push("");
  for (const t of LEARNING_TOPICS) {
    const cnt = (byTopic.get(t.key) ?? []).length;
    lines.push(`- ${t.icon} **${t.name}** (${cnt} درس) — ${t.goal}`);
  }
  lines.push("");

  // golden rules: best lessons across topics
  const golden = store.notes.filter((n) => n.quality >= 5).slice(0, 12);
  if (golden.length) {
    lines.push("## القواعد الذهبية (أعلى تقييم)");
    lines.push("");
    for (const n of golden) lines.push(`- ${n.lesson}${n.howToApply ? ` → *التطبيق:* ${n.howToApply}` : ""}`);
    lines.push("");
  }

  for (const t of LEARNING_TOPICS) {
    const notes = (byTopic.get(t.key) ?? []).sort((a, b) => b.quality - a.quality);
    if (!notes.length) continue;
    lines.push(`## ${t.icon} ${t.name}`);
    lines.push("");
    lines.push(`*الهدف:* ${t.goal}`);
    lines.push("");
    for (const n of notes) {
      lines.push(`### ${n.lesson}`);
      if (n.howToApply) lines.push(`- **التطبيق فالاستديو:** ${n.howToApply}`);
      lines.push(`- **المصدر:** [${n.source.host}](${n.source.url}) عبر ${n.source.engine} — ⭐${n.quality} — ${n.createdAt.slice(0, 10)}`);
      lines.push("");
    }
  }

  if (!store.notes.length) {
    lines.push("## ما زال ما كاينش دروس مسجلة");
    lines.push("");
    lines.push("شغّل بحث من صفحة «مهارة وتعلم» فالاستديو باش يبدا التعلم.");
    lines.push("");
  }

  lines.push("## سجل جلسات التعلم");
  lines.push("");
  lines.push("| التاريخ | الموضوع | المصادر | دروس | المحرك |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const l of store.log.slice(0, 25)) {
    const t = LEARNING_TOPICS.find((x) => x.key === l.topic);
    lines.push(`| ${l.at.slice(0, 16).replace("T", " ")} | ${t?.name ?? l.topic} | ${l.sourcesRead} | ${l.notesAdded} | ${l.engines.join("+") || "—"} |`);
  }
  lines.push("");

  fs.writeFileSync(SKILL_FILE, lines.join("\n"), "utf8");
  return { path: SKILL_FILE, notes: store.notes.length, topics: byTopic.size };
}

/* ── state for the UI ─────────────────────────────────────── */

export interface LearningState {
  stats: { notes: number; sources: number; topics: number; sessions: number; golden: number; updatedAt?: string };
  topics: Array<LearningTopic & { noteCount: number }>;
  notes: LearningNote[];
  log: LearningLog[];
  skill: { path: string; exists: boolean; updatedAt?: string; content?: string };
}

export function getLearningState(): LearningState {
  const store = loadStore();
  let skillContent: string | undefined;
  try {
    skillContent = fs.readFileSync(SKILL_FILE, "utf8");
  } catch {
    /* not compiled yet */
  }
  const sources = new Set(store.notes.map((n) => n.source.url)).size;
  const topicsWithNotes = new Set(store.notes.map((n) => n.topic)).size;
  return {
    stats: {
      notes: store.notes.length,
      sources,
      topics: topicsWithNotes,
      sessions: store.log.length,
      golden: store.notes.filter((n) => n.quality >= 5).length,
      ...(store.updatedAt ? { updatedAt: store.updatedAt } : {}),
    },
    topics: LEARNING_TOPICS.map((t) => ({ ...t, noteCount: store.notes.filter((n) => n.topic === t.key).length })),
    notes: store.notes.sort((a, b) => b.quality - a.quality || b.createdAt.localeCompare(a.createdAt)),
    log: store.log.slice(0, 30),
    skill: {
      path: SKILL_FILE,
      exists: Boolean(skillContent),
      ...(skillContent ? { content: skillContent } : {}),
      ...(skillContent ? { updatedAt: fs.statSync(SKILL_FILE).mtime.toISOString() } : {}),
    },
  };
}

/** Manual note added by the operator. */
export function addManualNote(input: { topic: string; lesson: string; howToApply?: string; url?: string; quality?: number }): LearningNote {
  const store = loadStore();
  const topicKey = LEARNING_TOPICS.some((t) => t.key === input.topic) ? input.topic : "mindset";
  const note: LearningNote = {
    id: uid("manual"),
    topic: topicKey,
    lesson: input.lesson.trim().slice(0, 500),
    howToApply: (input.howToApply ?? "").trim().slice(0, 500),
    quality: Math.min(Math.max(input.quality ?? 4, 1), 5),
    source: { url: input.url?.trim() || "(خبرة داخلية)", title: "ملاحظة يدوية من المشغل", host: input.url ? hostOf(input.url) : "الاستديو", engine: "manual" },
    createdAt: new Date().toISOString(),
  };
  store.notes.push(note);
  saveStore(store);
  digestSkillFile();
  return note;
}

export function deleteNote(noteId: string): boolean {
  const store = loadStore();
  const before = store.notes.length;
  store.notes = store.notes.filter((n) => n.id !== noteId);
  const changed = store.notes.length !== before;
  if (changed) {
    saveStore(store);
    digestSkillFile();
  }
  return changed;
}
