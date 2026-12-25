/**
 * BOOST SYSTEM v2 — SEO & reach engine for GTA 6 Vibes Shorts.
 *
 * For every clip it produces a complete publishing package:
 *  - BILINGUAL hook title (Arabic + English, AI when enabled, templates otherwise)
 *  - CTA description
 *  - 500+ hashtag POOL (stored in DB) — YouTube gets the top 60 (platform rule:
 *    more than 60 hashtags makes YouTube IGNORE ALL of them)
 *  - YouTube keyword tags (deduped, ≤30, no '#')
 *  - virality score (0-100) heuristic
 *  - best publish slot (Africa/Casablanca prime time)
 *
 * Called from:
 *  - API POST /api/clips/[id]/boost   (single clip, manual button)
 *  - API POST /api/boost/bulk         (all clips of a video)
 *  - publish route + scheduler tick   (fills missing metadata pre-upload)
 */

import { db } from "@/lib/db";
import { getSettings, type StudioSettings } from "@/lib/settings";
import { generateMetadata } from "@/lib/glm";

export type BoostPack = {
  hashtags: string[];
  keywords: string[];
};

/** Niche hashtag packs — 3-5 focused tags beat long lists. */
export const BOOST_PACKS: Record<string, BoostPack> = {
  gta: {
    hashtags: ["#GTA6", "#GTAVI", "#GTA6Gameplay", "#RockstarGames", "#GTA"],
    keywords: ["gta 6", "gta vi", "gta 6 gameplay", "gta 6 shorts", "rockstar games", "gta clips"],
  },
  gaming: {
    hashtags: ["#GamingShorts", "#Gameplay", "#GamingClips", "#ViralGaming"],
    keywords: ["gaming shorts", "gameplay clips", "viral gaming"],
  },
  viral: {
    hashtags: ["#Shorts", "#Viral", "#Trending", "#FYP"],
    keywords: ["viral shorts", "trending clips"],
  },
  darija: {
    hashtags: ["#GamerMaroc", "#GamingMaroc", "#Morocco"],
    keywords: ["gaming morocco"],
  },
};

const CTA_LINE = "فيديو جديد كل يوم — اشترك الآن حتى لا يفوتك شيء 👀🔥";

/** Support link added to every published description (YouTube Shorts + Reels). */
export const KOFI_LINE = "☕ دعم القناة: https://ko-fi.com/brontou";

/** Support link added to every published description (YouTube Shorts + Reels). */
export const KOFI_LINE = "☕ دعم القناة: https://ko-fi.com/brontou";

/**
 * YouTube hard rule: a video with MORE than 60 hashtags gets ALL hashtags
 * ignored by YouTube. So the description carries the TOP 60 of the pool.
 */
export const YOUTUBE_HASHTAG_CAP = 60;

/** Bilingual (AR + EN) hook titles — templates used when AI is off/unavailable. */
const BILINGUAL_TEMPLATES = [
  (m: { score: number; dur: number; start: number }) =>
    `شاهد ما حدث في الدقيقة ${Math.floor(m.start / 60) + 1} 😱 | You Won't Believe This GTA 6 Moment`,
  (m: { score: number }) =>
    `لحظة ${m.score >= 85 ? "أسطورية" : "خطيرة"} لا تُنسى 🎮 | Insane GTA 6 Highlight`,
  () =>
    `هذه اللقطة ستجعلك تعيد الفيديو 🔥 | This GTA 6 Clip Is Pure Chaos`,
  (m: { dur: number }) =>
    `${m.dur <= 15 ? "15 ثانية" : "دقيقة كاملة"} من الجنون في GTA 6 😂 | Craziest GTA 6 Gameplay`,
  () =>
    `احكم بنفسك… شاهد هذه اللقطة 😅 | The Riskiest Play of the Day`,
];

/**
 * Massive niche hashtag pool (500+ unique). Programmatic composition:
 * core gaming × suffix matrix, plus curated Arabic/English/community sets.
 * Order matters: the top of the list is what goes to YouTube (first 60).
 */
export function buildHashtagPool(): string[] {
  const head = [
    "#Shorts", "#GTA6", "#GTAVI", "#GTA6Gameplay", "#RockstarGames", "#GTA",
    "#GamingShorts", "#Gameplay", "#GamingClips", "#ViralGaming", "#GamerMaroc", "#GamingMaroc",
  ];
  const cores = [
    "gta", "gta6", "gtavi", "rockstar", "gameplay", "gaming", "gamer", "clip", "clips",
    "moment", "moments", "highlight", "highlights", "epic", "insane", "viral", "trending",
    "streamer", "stream", "live", "play", "player", "gaminglife", "gamerlife", "pcgaming",
    "openworld", "rpg", "actiongame", "videogame", "videogames", "game", "games",
    "shortsfeed", "shortsclip", "youtubeshorts", "gamingcommunity", "gamingmoments",
    "funny", "funnymoments", "fails", "wins", "pvp", "action", "adventure", "explore",
  ];
  const tails = [
    "", "shorts", "clips", "gameplay", "moments", "highlights", "daily", "community",
    "2026", "youtube", "tiktok", "reels", "worldwide", "arab", "maroc", "morocco",
    "darija", "menara", "gulf", "saudi", "egypt", "algeria", "tunisia", "africa",
  ];
  const out = new Set<string>(head);
  for (const c of cores) for (const t of tails) out.add("#" + (c + t));
  const extra = [
    "#GTA6Vibes", "#GTA6Clips", "#GTA6Moments", "#GTA6Community", "#GTA6Shorts", "#GTA6Life",
    "#RockstarFans", "#OpenWorldGames", "#GamingHighlights", "#EpicGameplay", "#ProGamer",
    "#ProPlayer", "#TopGameplay", "#BestClips", "#DailyClips", "#ClipsDaily", "#GamingHub",
    "#GamingWorld", "#GamingZone", "#GamingAddict", "#InstaGamer", "#TwitchClips", "#KickClips",
    "#StreamClips", "#ViralShorts", "#ViralVideo", "#ViralClips", "#TrendingShorts", "#TrendingNow",
    "#ExploreMore", "#ExploreGaming", "#FYPShorts", "#ForYou", "#ForYouPage", "#ExplorePage",
    "#GameplayDaily", "#GameplayMoments", "#GameplayHighlights", "#GamerZone", "#GamerCommunity",
    "#ArabGamers", "#ArabGaming", "#MENAGaming", "#MENA", "#MiddleEastGaming",
    "#MoroccanGamer", "#MarocGaming", "#MarocGamer", "#CasablancaGamer", "#DarijaGaming",
    "#GTAOnline", "#GTA5", "#GTA5Clips", "#RockstarEditor", "#LosSantos", "#ViceCity",
    "#Leonida", "#JasonAndLucia", "#GTAFans", "#GTACommunity", "#GTAMoments", "#GTAFunny",
    "#GTAFails", "#GTAWins", "#GTARaces", "#GTACars", "#CarChase", "#PoliceChase", "#OpenWorld",
    "#NextGenGaming", "#PS5Games", "#XboxGames", "#PCGames", "#GamingSetup", "#GamingNews",
    "#GamingVibes", "#GamingDaily", "#GamingIsLife", "#GamersOfYouTube", "#ShortsGaming",
    "#ShortsViral", "#ShortsVideo", "#YouTubeGaming", "#YouTubeGamer", "#VideoShorts",
  ];
  for (const e of extra) out.add(e);
  return Array.from(out);
}

export type BoostPackage = {
  title: string;
  description: string;
  hashtags: string[];
  tags: string[];
  virality: number;
  bestSlot: { label: string; hourLocal: number; reason: string };
  aiGenerated: boolean;
};

export type BoostResult = BoostPackage & { clipId: string; changed: boolean };

/** Prime-time windows for a Morocco-based gaming audience (Africa/Casablanca). */
export function bestPublishSlot(now = new Date()): BoostResult["bestSlot"] {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Africa/Casablanca" }).format(now)
  );
  const slots = [
    { from: 12, to: 14, hourLocal: 13, label: "13:00", reason: "غداء / استراحة — تفاعل سريع" },
    { from: 18, to: 23, hourLocal: 20, label: "20:00", reason: "ذروة الجايمينغ ف المغرب — أقوى وقت" },
    { from: 23, to: 2, hourLocal: 0, label: "00:00", reason: "نايمين كايقلبو ف التيليفون" },
  ];
  const active = slots.find((s) => (s.from <= s.to ? hour >= s.from && hour < s.to : hour >= s.from || hour < s.to));
  if (active) return { label: active.label, hourLocal: active.hourLocal, reason: `${active.reason} — دابا هو الوقت المثالي` };
  const next = slots.find((s) => s.hourLocal > hour) ?? slots[1];
  return { label: next.label, hourLocal: next.hourLocal, reason: `${next.reason} — نقّر النشر حتى هاد الوقت` };
}

/** Heuristic reach score 0-100: AI score + duration sweet spot + hook words. */
export function viralityScore(clip: { score: number | null; endSec: number; startSec: number; title: string | null }): number {
  const dur = Math.max(1, clip.endSec - clip.startSec);
  // duration: 15-40s is the Shorts sweet spot
  const durScore = dur >= 15 && dur <= 40 ? 30 : dur < 15 ? 22 : 18;
  const aiScore = Math.round(((clip.score ?? 60) / 100) * 45);
  const hookBonus = clip.title && /[?!😱🔥😂💀]/.test(clip.title) ? 10 : 5;
  const engagementCta = CTA_LINE.length > 0 ? 15 : 0;
  return Math.min(100, durScore + aiScore + hookBonus + engagementCta);
}

function buildPackage(clip: {
  title: string | null; description: string | null; hashtags: string | null;
  score: number | null; startSec: number; endSec: number;
}, videoFilename: string, aiTitle?: string | null): BoostPackage {
  const dur = Math.max(1, Math.round(clip.endSec - clip.startSec));
  const virality = viralityScore(clip);
  const bestSlot = bestPublishSlot();

  // Bilingual title: AI output (already AR|EN from the prompt) or a template.
  // Never a plain Latin-only title — Arabic always comes first.
  let title = aiTitle?.trim() || clip.title?.trim() || "";
  const looksArabic = /[\u0600-\u06FF]/.test(title);
  if (!title || !looksArabic) {
    title = BILINGUAL_TEMPLATES[Math.floor(Math.random() * BILINGUAL_TEMPLATES.length)]({
      score: clip.score ?? 60, dur, start: clip.startSec,
    });
  }

  // Full 500+ pool stored in DB (reusable for TikTok/Reels/X), while the
  // YouTube description gets only the TOP 60 — YouTube ignores ALL hashtags
  // on videos carrying more than 60.
  const pool = buildHashtagPool();
  const headTags = Array.from(new Set(["#Shorts", ...pool])).slice(0, YOUTUBE_HASHTAG_CAP);
  const keywords = Array.from(new Set([
    ...BOOST_PACKS.gta.keywords, ...BOOST_PACKS.gaming.keywords, ...BOOST_PACKS.viral.keywords,
  ])).slice(0, 25);

  const baseDesc = clip.description?.trim() || title;
  const description = `${baseDesc}\n\n${CTA_LINE}\n${KOFI_LINE}\n\nSource: ${videoFilename}\n${headTags.join(" ")}`;

  return { title, description, hashtags: pool, tags: keywords, virality, bestSlot, aiGenerated: Boolean(aiTitle) };
}

/** Build boost for one clip row (with video include). */
export async function buildBoostForClip(
  clip: { id: string; title: string | null; description: string | null; hashtags: string | null; score: number | null; startSec: number; endSec: number; videoId: string },
  settings: StudioSettings
): Promise<BoostPackage> {
  const video = await db.video.findUnique({ where: { id: clip.videoId }, select: { filename: true } });
  let aiTitle: string | null = null;
  if (settings.aiEnabled) {
    const cand = await db.candidate.findFirst({ where: { videoId: clip.videoId, startSec: clip.startSec } });
    const meta = await generateMetadata(
      `Short clip from GTA 6 gameplay "${video?.filename ?? "video"}", ${Math.round(clip.endSec - clip.startSec)}s, ` +
        `starts at ${Math.round(clip.startSec)}s, detection score ${Math.round(clip.score ?? 60)}/100. ` +
        (cand?.glmReason ? `Vision model noted: ${cand.glmReason}.` : "") +
        ` Write ONE bilingual hook title: Modern Standard Arabic (فصحى — never dialect/darija, curiosity-driven, 1-2 emoji) then " | " then a short English hook. Max 95 chars total.`,
      settings
    );
    aiTitle = meta?.title ?? null;
  }
  return buildPackage(clip, video?.filename ?? "video.mp4", aiTitle);
}

/**
 * Boost one clip in DB. Fills missing/weak metadata; `force` regenerates even if filled.
 * Returns the applied package.
 */
export async function boostClip(clipId: string, opts: { force?: boolean } = {}): Promise<BoostResult> {
  const clip = await db.clip.findUnique({ where: { id: clipId } });
  if (!clip) throw new Error("Clip not found");

  const settings = await getSettings();
  const currentTags: string[] = (() => {
    try { return JSON.parse(clip.hashtags || "[]"); } catch { return []; }
  })();
  const hasWeakMeta = !clip.title?.trim() || currentTags.filter((t) => !t.startsWith("#Shorts")).length < 3;
  if (!opts.force && !hasWeakMeta) {
    const pkg = buildPackage(clip, "video.mp4", null);
    return { clipId, ...pkg, changed: false };
  }

  const boost = await buildBoostForClip(clip, settings);
  await db.clip.update({
    where: { id: clipId },
    data: { title: boost.title, description: boost.description, hashtags: JSON.stringify(boost.hashtags) },
  });
  return { clipId, ...boost, changed: true };
}

/** Enrich a clip object right before publishing (no AI call, pure pack fill). */
export function enrichForPublish(clip: {
  title: string | null; description: string | null; hashtags: string | null;
  score: number | null; startSec: number; endSec: number;
}, videoFilename: string): BoostPackage {
  return buildPackage(clip, videoFilename, null);
}

/* ═══════════════════════ AUDIENCE TARGETING SYSTEMS ═══════════════════════
 *
 * Two dedicated targeting systems, each with its own hook-title style,
 * curated hashtag set, CTA language and prime-time windows:
 *
 *  🌍 international — English-only hooks, global/US-EU hashtags, US-EU prime
 *     times (Morocco local clock). For reaching US/EU/Gulf gaming audiences.
 *  🇲🇦 arabic       — Darija/Arabic hooks, Arabic + Moroccan hashtags,
 *     Morocco & Arab-world prime times. For the home crowd.
 *
 * Applying a pack rewrites the clip's title/description/hashtags and stores
 * the pack key on clip.audience so publish + scheduler reuse the same style.
 */

export type AudienceKey = "international" | "arabic";

export type AudienceSlot = { label: string; hourLocal: number; reason: string };

type SlotDef = AudienceSlot & { from: number; to: number };

export type AudiencePack = {
  key: AudienceKey;
  emoji: string;
  name: string;
  nameEn: string;
  badge: string;
  language: string;
  description: string;
  uiAccent: string;        // wrapper gradient for the UI card
  chipColor: string;       // hashtag chip classes
  buttonGradient: string;  // apply button gradient
  borderActive: string;    // active-state ring on clip quick buttons
  titles: string[];        // hook title pool (picked deterministically per clip)
  hashtags: string[];      // ordered: top first — YouTube keeps the first 60
  keywords: string[];      // YouTube keyword tags (no '#')
  cta: string;
  slots: SlotDef[];        // prime-time windows (Africa/Casablanca clock)
};

export const AUDIENCE_PACKS: Record<AudienceKey, AudiencePack> = {
  international: {
    key: "international",
    emoji: "🌍",
    name: "الجمهور العالمي",
    nameEn: "International / US-EU",
    badge: "English",
    language: "English",
    description:
      "عناوين تشويقية بالإنجليزية، هاشتاغات عالمية (PS5 / Xbox / FYP) وتوقيت ذروة أمريكا وأوروبا — باش يوصل الفيديو لجمهور خارجي يابس.",
    uiAccent: "from-sky-500/40 via-indigo-500/15 to-transparent",
    chipColor: "text-sky-300 bg-sky-500/10 border-sky-400/30",
    buttonGradient: "from-sky-500 to-indigo-500",
    borderActive: "border-sky-400/60 bg-sky-500/25 text-sky-200",
    titles: [
      "Wait For It… GTA 6 Went WRONG 😱 #Shorts",
      "POV: GTA 6 in 2026 Hits Different 🔥",
      "This GTA 6 Moment Should Be ILLEGAL 💀",
      "Bro Really Did THAT in GTA 6?! 🤯 #Shorts",
      "GTA 6 Physics Never Disappoint 💀",
      "The Most CHAOTIC GTA 6 Clip Today 🔥",
      "You Won't Believe This GTA 6 Save 😱",
      "GTA 6 Players Will Understand This 😂",
    ],
    hashtags: [
      "#Shorts", "#GTA6", "#GTAVI", "#GTA6Gameplay", "#RockstarGames", "#GTA",
      "#GamingShorts", "#Viral", "#Trending", "#FYP", "#ForYou",
      "#GTAOnline", "#GTA5", "#OpenWorldGames", "#PS5Games", "#XboxGames", "#PCGaming",
      "#Gamer", "#YouTubeGaming", "#GamersOfYouTube", "#ViralShorts", "#TrendingShorts",
      "#EpicGameplay", "#GTA6Clips", "#GTA6Moments", "#GTA6Shorts", "#GTAFunny",
      "#GTAFails", "#GTAWins", "#FunnyMoments", "#GamingCommunity", "#NextGenGaming",
      "#LosSantos", "#ViceCity", "#Leonida", "#JasonAndLucia", "#RockstarFans",
      "#GTACommunity", "#GTAFans", "#GTA6Vibes", "#StreamClips", "#ShortsGaming",
      "#GameplayDaily", "#ProGamer", "#TopGameplay", "#ActionGames", "#VideoGames",
      "#OpenWorld", "#CarChase", "#PoliceChase", "#GTA6News", "#GamingVibes",
      "#DailyClips", "#BestClips", "#GamingClips", "#ViralGaming", "#Gameplay",
    ],
    keywords: [
      "gta 6", "gta vi", "gta 6 gameplay", "gta 6 shorts", "rockstar games",
      "gta 6 funny moments", "gta 6 fails", "gaming shorts", "viral gaming clips",
      "open world games", "ps5 gameplay", "gta 6 online", "gta clips", "gta fails",
    ],
    cta: "New GTA 6 Short EVERY DAY — Subscribe so you never miss the next one 👀🔥",
    slots: [
      { from: 12, to: 16, hourLocal: 13, label: "13:00", reason: "ذروة أوروبا — وقت الغداء (CET)" },
      { from: 16, to: 19, hourLocal: 17, label: "17:00", reason: "شرق أمريكا وقت الغداء + الخليج ف الذروة" },
      { from: 19, to: 3, hourLocal: 0, label: "00:00", reason: "Prime Time أمريكا — أقوى وقت للجمهور العالمي" },
    ],
  },
  arabic: {
    key: "arabic",
    emoji: "🇲🇦",
    name: "الجمهور العربي",
    nameEn: "Arabic (MSA) / English",
    badge: "فصحى · English",
    language: "العربية الفصحى / English",
    description:
      "عناوين بالعربية الفصحى + جملة إنجليزية قصيرة، هاشتاغات عربية (#قيمرز #ألعاب) وتوقيت الوطن العربي — للجمهور العربي الواسع.",
    uiAccent: "from-emerald-500/40 via-amber-500/15 to-transparent",
    chipColor: "text-emerald-300 bg-emerald-500/10 border-emerald-400/30",
    buttonGradient: "from-emerald-500 to-amber-500",
    borderActive: "border-emerald-400/60 bg-emerald-500/25 text-emerald-200",
    titles: [
      "شاهد ما حدث هنا 😱 #GTA6",
      "هذه اللحظة لم تكن متوقعة 💀 #GTA6",
      "من ظن أنه سيصل إلى هذا المستوى؟ 😂 #Shorts",
      "شاهد كيف هربوا من الشرطة 🚔🔥",
      "هذه أفضل لقطة اليوم 🔥 #GTA6",
      "لم تشاهد مثل هذه اللقطة من قبل 😱",
      "لحظة أسطورية في GTA 6 🎮🔥 #Shorts",
      "اللاعب الذي خسر كل شيء في ثانية 💀",
    ],
    hashtags: [
      "#Shorts", "#GTA6", "#GTAVI", "#GTA6Gameplay", "#RockstarGames", "#GTA",
      "#GamingShorts", "#GamerMaroc", "#GamingMaroc", "#Morocco",
      "#المغرب", "#المغرب_العربي", "#جي_تي_اي_6", "#جي_تي_اي", "#ألعاب", "#العاب",
      "#قيمرز", "#قيمرز_المغرب", "#جيمنغ", "#شورتس", "#شورتس_يوتيوب", "#ترند",
      "#ترند", "#اكسبلور", "#فيرال", "#العربية", "#لغة_العربية", "#ترند_العرب",
      "#مقاطع_العاب", "#العاب_فيديو", "#كوميديا", "#ضحك",
      "#ArabGamers", "#ArabGaming", "#MENAGaming", "#ArabicGamer", "#ArabicGaming",
      "#GTA6Arab", "#GTA6Clips", "#GTA6Moments",
      "#Viral", "#Trending", "#GTACommunity", "#GTAFans", "#GTA6Vibes", "#GamingClips",
    ],
    keywords: [
      "gta 6", "جي تي اي 6", "ألعاب", "قيمرز", "قيمينغ عربي", "ألعاب فيديو",
      "مقاطع ألعاب", "gta 6 gameplay", "شورتس", "gaming shorts", "gta clips",
    ],
    cta: CTA_LINE,
    slots: [
      { from: 12, to: 16, hourLocal: 13, label: "13:00", reason: "الغداء / استراحة — تفاعل سريع" },
      { from: 16, to: 23, hourLocal: 20, label: "20:00", reason: "ذروة الجايمينغ ف المغرب — أقوى وقت" },
      { from: 23, to: 3, hourLocal: 0, label: "00:00", reason: "بعد العشاء — الجمهور كايقلب ف التيليفون" },
    ],
  },
};

export const AUDIENCE_KEYS: AudienceKey[] = ["international", "arabic"];

export function isAudienceKey(v: string | null | undefined): v is AudienceKey {
  return v === "international" || v === "arabic";
}

/** Best slot right now for a given pack (Africa/Casablanca clock). */
export function bestSlotForPack(pack: AudiencePack, now = new Date()): AudienceSlot {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Africa/Casablanca" }).format(now)
  );
  const active = pack.slots.find((s) =>
    s.from <= s.to ? hour >= s.from && hour < s.to : hour >= s.from || hour < s.to
  );
  if (active) {
    return { label: active.label, hourLocal: active.hourLocal, reason: `${active.reason} — دابا هو الوقت المثالي` };
  }
  const next = pack.slots.find((s) => s.hourLocal > hour) ?? pack.slots[1];
  return { label: next.label, hourLocal: next.hourLocal, reason: `${next.reason} — نقّر النشر حتى هاد الوقت` };
}

/** Stable per-clip title pick (same clip → same title, no random churn). */
function clipHash(id: string): number {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

export type AudiencePackage = BoostPackage & {
  audience: AudienceKey;
  audienceName: string;
  cta: string;
  slots: AudienceSlot[];
};

/** Build the full publishing package for one audience pack (pure, no AI call). */
export function buildAudiencePackage(
  clip: {
    id: string; title: string | null; description: string | null; hashtags: string | null;
    score: number | null; startSec: number; endSec: number;
  },
  audienceKey: AudienceKey,
  videoFilename: string
): AudiencePackage {
  const pack = AUDIENCE_PACKS[audienceKey];
  const dur = Math.max(1, Math.round(clip.endSec - clip.startSec));
  const virality = viralityScore(clip);
  const bestSlot = bestSlotForPack(pack);

  const title = pack.titles[clipHash(clip.id) % pack.titles.length];
  const topTags = pack.hashtags.slice(0, YOUTUBE_HASHTAG_CAP);
  if (!topTags.includes("#Shorts")) topTags.unshift("#Shorts");

  const baseDesc = clip.description?.trim() || title;
  const description = audienceKey === "international"
    ? `${baseDesc}\n\n${pack.cta}\n\nSource: ${videoFilename} · ${dur}s\n${topTags.join(" ")}\n\nKeywords: ${pack.keywords.join(", ")}`
    : `${baseDesc}\n\n${pack.cta}\n\nالمصدر: ${videoFilename} · ${dur} ثواني\n${topTags.join(" ")}`;

  return {
    title,
    description,
    hashtags: pack.hashtags,
    tags: pack.keywords,
    virality,
    bestSlot,
    aiGenerated: false,
    audience: audienceKey,
    audienceName: pack.name,
    cta: pack.cta,
    slots: pack.slots.map(({ label, hourLocal, reason }) => ({ label, hourLocal, reason })),
  };
}

export type AudienceApplyResult = {
  clipId: string;
  audience: AudienceKey;
  title: string;
  hashtags: string[];
  virality: number;
  bestSlot: AudienceSlot;
};

/** Apply an audience pack to ONE clip (rewrites metadata + stores pack key). */
export async function applyAudience(clipId: string, audienceKey: AudienceKey): Promise<AudienceApplyResult> {
  const clip = await db.clip.findUnique({
    where: { id: clipId },
    include: { video: { select: { filename: true } } },
  });
  if (!clip) throw new Error("Clip not found");

  const pkg = buildAudiencePackage(clip, audienceKey, clip.video?.filename ?? "video.mp4");
  await db.clip.update({
    where: { id: clipId },
    data: {
      title: pkg.title,
      description: pkg.description,
      hashtags: JSON.stringify(pkg.hashtags),
      audience: audienceKey,
    },
  });
  return { clipId, audience: audienceKey, title: pkg.title, hashtags: pkg.hashtags, virality: pkg.virality, bestSlot: pkg.bestSlot };
}

/** Apply an audience pack to ALL clips (default: only not-yet-published ones). */
export async function applyAudienceToAll(
  audienceKey: AudienceKey,
  onlyUnpublished = true
): Promise<{ total: number; applied: number; results: AudienceApplyResult[] }> {
  const clips = await db.clip.findMany({
    where: onlyUnpublished ? { youtubeId: null } : undefined,
    orderBy: { score: "desc" },
  });
  const results: AudienceApplyResult[] = [];
  for (const clip of clips) {
    results.push(await applyAudience(clip.id, audienceKey));
  }
  return { total: clips.length, applied: results.length, results };
}

/** Serializable pack preview for the UI (GET /api/audience). */
export function audiencePackPreview(pack: AudiencePack) {
  return {
    key: pack.key,
    emoji: pack.emoji,
    name: pack.name,
    nameEn: pack.nameEn,
    badge: pack.badge,
    language: pack.language,
    description: pack.description,
    uiAccent: pack.uiAccent,
    chipColor: pack.chipColor,
    buttonGradient: pack.buttonGradient,
    borderActive: pack.borderActive,
    sampleTitle: pack.titles[0],
    hashtagCount: pack.hashtags.length,
    topHashtags: pack.hashtags.slice(0, 12),
    hashtags: pack.hashtags,
    cta: pack.cta,
    slots: pack.slots.map(({ label, hourLocal, reason }) => ({ label, hourLocal, reason })),
  };
}
