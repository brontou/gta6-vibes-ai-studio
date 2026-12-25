/**
 * Title linting for YouTube — adapted from the yt-package skill
 * (github.com/Jakeschincariol/youtube-agent-skill, MIT) with Arabic rules.
 *
 * A title that repeats the thumbnail wastes half the click surface; vague
 * adjectives ("مجنون/رهيب/insane") score worse than a number, name or date.
 */
export interface TitleLint {
  ok: boolean;
  score: number; // 0-100
  issues: string[];
  good: string[];
}

const DESKTOP = 60;
const HARD = 100;

const VAGUE_EN = new Set([
  "amazing", "incredible", "insane", "crazy", "huge", "massive", "ultimate",
  "best", "powerful", "secret", "revolutionary", "mindblowing", "epic",
  "perfect", "complete", "everything",
]);
const VAGUE_AR = new Set([
  "مذهل", "رهيب", "أسطوري", "مثالي", "سر", "سري", "ثوري", "خطير", "خيالي",
  "جميل", "رائع", "عظيم", "قوي", "ضخم", "كامل", "كل", "شيء",
  "مجنون", "هائل", "جامد", "فظيع",
]);

// قواعد من محرك التعلم (دروس hooks-titles/copywriting/packaging):
// فجوة فضول (سؤال/تويست) كتوقف السكرول — والهوك ضعيف فالبداية كيقتل الـCTR.
const CURIOSITY_START = ["لماذا", "كيف", "ماذا", "ما هو", "ما هي", "من", "أين", "هل", "علاش", "واش", "شنو"];
const SUSPENSE_WORDS = ["النهاية", "التويست", "ما توقعش", "ماكانتش", "ما توقعتش", "مفاجئة", "ما بعرفش"];

// Arabic-aware word splitter (letters incl. Arabic ranges, digits, apostrophes)
function words(t: string): string[] {
  return t.toLowerCase().match(/[\u0600-\u06FFa-z0-9']+/g) ?? [];
}

export function lintTitle(title: string): TitleLint {
  const t = title.trim();
  const n = t.length;
  const issues: string[] = [];
  const good: string[] = [];
  let score = 100;

  if (n > HARD) {
    issues.push(`${n} حرف — الحد ديال يوتوب هو ${HARD}`);
    score -= 30;
  } else if (n > DESKTOP) {
    issues.push(`${n} حرف — البحث فالديسكتوب كيقطع حدا ${DESKTOP}`);
    score -= 12;
  } else {
    good.push(`${n} حرف — داخل الحد`);
  }

  const caps = t.split(/\s+/).filter((w) => w.length > 2 && w === w.toUpperCase() && /[A-Z]/.test(w));
  if (caps.length > 2) {
    issues.push(`${caps.length} كلمات ALL-CAPS — جوج هو السقف قبل ما يبان spam`);
    score -= 10;
  }

  const vague = words(t).filter((w) => {
    for (const stem of [...VAGUE_EN, ...VAGUE_AR]) {
      if (w === stem) return true;
      // مطابقة الجذع للكلمات العربية المؤنثة/الجمع (أسطوري → أسطورية)
      if (stem.length >= 4 && /[\u0600-\u06FF]/.test(stem) && w.startsWith(stem)) return true;
    }
    return false;
  });
  if (vague.length > 0) {
    issues.push(`كلمات غامضة: ${[...new Set(vague)].join(", ")} — بديل برقم، اسم ولا تاريخ`);
    score -= 10 * vague.length;
  }

  const nums = t.match(/\d[\d,.]*%?/g);
  if (nums) {
    good.push(`فيه رقم (${nums.join(", ")}) — كيزيد الثقة`);
    score += 5;
  }

  // فجوة فضول: سؤال صريح ولا كلمة تويست/مفاجأة — درس ⭐ من بنك التعلم
  const firstWord = words(t)[0] ?? "";
  const hasQuestion = t.includes("؟") || CURIOSITY_START.includes(firstWord);
  const suspense = SUSPENSE_WORDS.filter((w) => t.includes(w));
  if (hasQuestion || suspense.length > 0) {
    const why = hasQuestion ? "سؤال/فجوة فضول" : `تويست (${suspense.join(", ")})`;
    good.push(`${why} — كيوقف السكرول`);
    score += 5;
  }

  // الهوك الضعيف فالبداية: أول كلمة غامضة = أول انطباع ضعيف
  const firstWordVague = firstWord && [...VAGUE_EN, ...VAGUE_AR].some((stem) => firstWord === stem || (stem.length >= 4 && /[\u0600-\u06FF]/.test(stem) && firstWord.startsWith(stem)));
  if (firstWordVague) {
    issues.push(`الهاوك كيبدا بكلمة ضعيفة — بدا برقم، سؤال ولا لحظة`);
    score -= 5;
  }

  const ar = /[\u0600-\u06FF]/.test(t);
  if (ar) good.push("عنوان بالعربية — كيمشي مع الجمهور ديالك");
  else if (/\p{Emoji}/u.test(t)) good.push("emoji فالعنوان");

  score = Math.max(0, Math.min(100, score));
  return { ok: issues.length === 0 && score >= 70, score, issues, good };
}

/** Auto-improve: truncate at a word boundary inside the desktop cut, drop vague tails. */
export function clampTitle(title: string, max = DESKTOP): string {
  let t = title.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  t = (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).trim();
  return t.replace(/[،,\-–—#]+$/, "").trim();
}
