/**
 * Lessons bridge — يربط ملف المهارة (SKILL.md / notes.json) بمولّد العناوين.
 *
 * يقرأ الدروس المسجلة من محرك التعلم (REA + GLM) ويحوّلها لقواعد قصيرة
 * تُحقن في system prompts ديال توليد العناوين والميتاداتا.
 * بلا دروس → يرجع "" والمولّد يخدم كالعادة (degrade gracefully).
 */
import fs from "fs";

const NOTES_FILE = "/home/z/my-project/data/learning/notes.json";

export interface TitleRules {
  rules: string[]; // نصوص قصيرة جاهزة للحقن في الـ prompt
  golden: string[]; // قواعد ذهبية ⭐5 من كل المواضيع المهمة للعناوين
  count: number;
}

const TITLE_TOPICS = new Set(["hooks-titles", "copywriting", "packaging", "retention", "storytelling"]);

let cache: { at: number; value: TitleRules } | null = null;
const TTL_MS = 10 * 60 * 1000;

function loadNotes(): Array<{ topic: string; lesson: string; howToApply: string; quality: number }> {
  try {
    const raw = fs.readFileSync(NOTES_FILE, "utf8");
    const parsed = JSON.parse(raw) as { notes?: Array<{ topic: string; lesson: string; howToApply: string; quality: number }> };
    return Array.isArray(parsed.notes) ? parsed.notes : [];
  } catch {
    return [];
  }
}

export function getTitleRules(force = false): TitleRules {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.value;

  const notes = loadNotes();
  const seen = new Set<string>();
  const rules: string[] = [];

  // 1) دروس مواضيع العناوين — الأعلى تقييماً أولاً
  for (const n of notes.filter((n) => TITLE_TOPICS.has(n.topic)).sort((a, b) => b.quality - a.quality)) {
    const key = n.lesson.slice(0, 40);
    if (seen.has(key)) continue;
    seen.add(key);
    if (rules.length >= 8) break;
    rules.push(n.lesson.slice(0, 140));
  }

  // 2) قواعد ذهبية ⭐5 من باقي المواضيع (مثل الانتظام)
  const golden: string[] = [];
  for (const n of notes.filter((n) => n.quality >= 5 && !TITLE_TOPICS.has(n.topic)).sort((a, b) => b.quality - a.quality)) {
    const key = n.lesson.slice(0, 40);
    if (seen.has(key)) continue;
    seen.add(key);
    if (golden.length >= 3) break;
    golden.push(n.lesson.slice(0, 140));
  }

  const value = { rules, golden, count: rules.length + golden.length };
  cache = { at: Date.now(), value };
  return value;
}

/** Block جاهز للحقن في system prompt — فارغ إذا ما كاينش دروس. */
export function buildLessonsPromptBlock(force = false): string {
  const { rules, golden, count } = getTitleRules(force);
  if (!count) return "";
  const lines = [
    "",
    "── قواعد تعلمها الاستديو بنفسه من مقالات الاحتراف (محرك التعلم REA) — طبّقها فكل عنوان: ──",
    ...rules.map((r, i) => `${i + 1}. ${r}`),
    ...golden.map((r) => `• ${r}`),
    "────────",
  ];
  return lines.join("\n");
}
