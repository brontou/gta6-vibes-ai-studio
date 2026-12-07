import ZAI from "z-ai-web-dev-sdk";
import fs from "fs";
import type { StudioSettings } from "./settings";

/**
 * Modular Z.ai GLM client.
 *
 * NOTE ON HONESTY: the functions below NEVER claim to have analyzed an
 * entire video. They receive a small sample of representative frames and
 * return structured JSON. When the AI is unavailable (no API key, model
 * error, rate limit) every function degrades gracefully to heuristic-only
 * results instead of failing the pipeline.
 */

export interface FrameEvaluation {
  index: number;
  score: number; // 0-100
  reason: string;
}

export interface ClipMetadata {
  title: string;
  description: string;
  hashtags: string[];
}

let zaiInstance: Awaited<ReturnType<typeof ZAI.create>> | null = null;

async function getClient() {
  if (!zaiInstance) zaiInstance = await ZAI.create();
  return zaiInstance;
}

export function parseJsonBlock<T>(raw: string): T | null {
  if (!raw) return null;
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

const EVAL_SYSTEM_PROMPT = `You are a highlight-detection engine for GTA 6 gameplay clips destined for YouTube Shorts.
You are shown a SMALL SAMPLE of frames extracted from candidate moments (never the full video).
Rate the entertainment value of each candidate from 0 to 100, considering action intensity, visual chaos,
crashes, chases, funny/absurd moments and scene variety.
Respond ONLY with valid JSON, no markdown:
{"evaluations":[{"index":0,"score":72,"reason":"short reason"}]}`;

export async function evaluateFrames(
  frames: { index: number; framePath: string }[],
  settings: StudioSettings
): Promise<FrameEvaluation[] | null> {
  if (!settings.aiEnabled || frames.length === 0) return null;
  try {
    const zai = await getClient();
    const content: Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string } }
    > = [
      {
        type: "text",
        text: `Rate these ${frames.length} gameplay frames (candidate moments) for YouTube Shorts entertainment value, 0-100 each.`,
      },
    ];
    for (const f of frames) {
      const b64 = fs.readFileSync(f.framePath).toString("base64");
      content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } });
    }
    const res = await zai.chat.completions.createVision({
      model: settings.glmVisionModel,
      messages: [
        { role: "system", content: EVAL_SYSTEM_PROMPT },
        { role: "user", content },
      ],
    });
    const raw: string = res?.choices?.[0]?.message?.content ?? "";
    const parsed = parseJsonBlock<{ evaluations: FrameEvaluation[] }>(raw);
    if (parsed?.evaluations?.length) {
      return parsed.evaluations
        .filter((e) => typeof e.index === "number" && typeof e.score === "number")
        .map((e) => ({
          index: e.index,
          score: Math.max(0, Math.min(100, Math.round(e.score))),
          reason: String(e.reason ?? "").slice(0, 300),
        }));
    }
    return null;
  } catch (err) {
    console.warn("[glm] vision evaluation unavailable, falling back to heuristics:", (err as Error).message);
    return null;
  }
}

const METADATA_SYSTEM_PROMPT = `أنت تكتب العناوين والأوصاف لفيديوهات YouTube Shorts من قيصات GTA 6.
اكتب كل شيء بالعربية الدارجة الجذابة (hype) — العنوان والأوصاف بالعربية حصراً.
أجب ONLY بصيغة JSON صحيحة، بلا markdown:
{"title":"بالعربية، حد أقصى 100 حرف، جذاب ومضحك","description":"بالعربية، حد أقصى 500 حرف","hashtags":["#GTA6","..."]}
الهاشتاغات: 5-8، يجب دائما إضافة #GTA6 و #GTAVI، ومواضيعية مثل #Shorts #GamingClips #فيل #سباق.`;

export async function generateMetadata(
  clipContext: string,
  settings: StudioSettings
): Promise<ClipMetadata | null> {
  if (!settings.aiEnabled) return null;
  try {
    const zai = await getClient();
    const res = await zai.chat.completions.create({
      model: settings.glmTextModel,
      messages: [
        { role: "system", content: METADATA_SYSTEM_PROMPT },
        { role: "user", content: clipContext },
      ],
      temperature: 0.9,
    });
    const raw: string = res?.choices?.[0]?.message?.content ?? "";
    const parsed = parseJsonBlock<Partial<ClipMetadata>>(raw);
    if (parsed?.title) {
      return {
        title: String(parsed.title).slice(0, 100),
        description: String(parsed.description ?? "").slice(0, 500),
        hashtags: Array.isArray(parsed.hashtags)
          ? parsed.hashtags.slice(0, 8).map((h) => String(h))
          : ["#GTA6", "#GTAVI", "#Shorts", "#GamingClips"],
      };
    }
    return null;
  } catch (err) {
    console.warn("[glm] metadata generation unavailable:", (err as Error).message);
    return null;
  }
}

export const FALLBACK_METADATA: ClipMetadata = {
  title: "لحظة مجنونة من GTA 6 🔥",
  description: "أفضل لحظة مكتشفة أوتوماتيكياً من قيصات GTA 6 — كليپ من GTA 6 Vibes AI Studio.",
  hashtags: ["#GTA6", "#GTAVI", "#Shorts", "#GamingClips", "#Gameplay"],
};

/* ── 💗 GTA VI ROMANCE module — romantic-moment detection ─────────────── */

const ROMANCE_EVAL_SYSTEM_PROMPT = `You are a romantic-scene detector for GTA 6 gameplay clips destined for a dedicated "GTA VI Romance" YouTube Shorts channel.
You are shown a SMALL SAMPLE of frames extracted from candidate moments (never the full video).
Rate how romantic / love-focused each moment is from 0 to 100: kisses, hugs, holding hands, flirting, dates, slow dancing, weddings, love story cutscenes, tender conversations, romantic sunsets, couples.
Moments that are pure action/shooting/racing with no romance must score 0-25.
Respond ONLY with valid JSON, no markdown:
{"evaluations":[{"index":0,"score":72,"reason":"short reason"}]}`;

export async function evaluateRomanceFrames(
  frames: { index: number; framePath: string }[],
  settings: StudioSettings
): Promise<FrameEvaluation[] | null> {
  if (!settings.aiEnabled || frames.length === 0) return null;
  try {
    const zai = await getClient();
    const content: Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string } }
    > = [
      {
        type: "text",
        text: `Rate these ${frames.length} GTA 6 frames for ROMANCE value (love/kiss/date/couple moments), 0-100 each. Non-romantic action must be low.`,
      },
    ];
    for (const f of frames) {
      const b64 = fs.readFileSync(f.framePath).toString("base64");
      content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } });
    }
    const res = await zai.chat.completions.createVision({
      model: settings.glmVisionModel,
      messages: [
        { role: "system", content: ROMANCE_EVAL_SYSTEM_PROMPT },
        { role: "user", content },
      ],
    });
    const raw: string = res?.choices?.[0]?.message?.content ?? "";
    const parsed = parseJsonBlock<{ evaluations: FrameEvaluation[] }>(raw);
    if (parsed?.evaluations?.length) {
      return parsed.evaluations
        .filter((e) => typeof e.index === "number" && typeof e.score === "number")
        .map((e) => ({
          index: e.index,
          score: Math.max(0, Math.min(100, Math.round(e.score))),
          reason: String(e.reason ?? "").slice(0, 300),
        }));
    }
    return null;
  } catch (err) {
    console.warn("[glm] romance evaluation unavailable:", (err as Error).message);
    return null;
  }
}

const ROMANCE_METADATA_SYSTEM_PROMPT = `أنت كاتب العناوين والأوصاف لقناة "GTA VI Romance" — قناة متخصصة فـ اللقطات الرومانسية والقصص الحب فـ GTA 6.
اكتب كل شيء بالعربية الدارجة الرومانسية الجذابة — العنوان والوصف بالعربية حصراً.
أسلوبك: حنين، إحساس، قصص حب، لحظات لا تنسى — مع لمسة خيالية (هي علاقة لوكاس وجيسي مثلاً حسب المشهد).
أجب ONLY بصيغة JSON صحيحة، بلا markdown:
{"title":"بالعربية، حد أقصى 100 حرف، رومانسي ومؤثر","description":"بالعربية، حد أقصى 500 حرف","hashtags":["#GTARomance","..."]}
الهاشتاغات: 5-8، يجب دائما إضافة #GTARomance و #GTAVI، ومواضيعية مثل #Shorts #LoveStory #رومانسية #حب.`;

export async function generateRomanceMetadata(
  clipContext: string,
  settings: StudioSettings
): Promise<ClipMetadata | null> {
  if (!settings.aiEnabled) return null;
  try {
    const zai = await getClient();
    const res = await zai.chat.completions.create({
      model: settings.glmTextModel,
      messages: [
        { role: "system", content: ROMANCE_METADATA_SYSTEM_PROMPT },
        { role: "user", content: clipContext },
      ],
      temperature: 0.9,
    });
    const raw: string = res?.choices?.[0]?.message?.content ?? "";
    const parsed = parseJsonBlock<Partial<ClipMetadata>>(raw);
    if (parsed?.title) {
      return {
        title: String(parsed.title).slice(0, 100),
        description: String(parsed.description ?? "").slice(0, 500),
        hashtags: Array.isArray(parsed.hashtags)
          ? parsed.hashtags.slice(0, 8).map((h) => String(h))
          : ["#GTARomance", "#GTAVI", "#Shorts", "#LoveStory"],
      };
    }
    return null;
  } catch (err) {
    console.warn("[glm] romance metadata unavailable:", (err as Error).message);
    return null;
  }
}

export const FALLBACK_ROMANCE_METADATA: ClipMetadata = {
  title: "لحظة رومانسية لا تُنسى في GTA 6 💗",
  description: "لحظة حب وحنين من قصص GTA 6 الرومانسية — من قناة GTA VI Romance.",
  hashtags: ["#GTARomance", "#GTAVI", "#Shorts", "#LoveStory", "#رومانسية"],
};
