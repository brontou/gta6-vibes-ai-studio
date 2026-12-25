import ZAI from "z-ai-web-dev-sdk";
import fs from "fs";
import type { StudioSettings } from "./settings";
import { buildLessonsPromptBlock } from "./lessons";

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

export interface GameDetection {
  isGta: boolean;
  game: string;
}

/**
 * Hard visual gate: identify the game in a frame. Used to enforce the
 * GTA-VI-ONLY channel rule — Counter-Strike / Fortnite / Rust / any other
 * game must be rejected even if the stream title says "GTA".
 * Fail-CLOSED: on any error we return isGta=false so nothing wrong is
 * ever published; clips can be re-verified later.
 */
export async function detectGameInFrame(
  framePath: string,
  settings: StudioSettings
): Promise<GameDetection> {
  if (!fs.existsSync(framePath)) return { isGta: false, game: "no-frame" };
  try {
    const zai = await getClient();
    const b64 = fs.readFileSync(framePath).toString("base64");
    const res = await zai.chat.completions.createVision({
      model: settings.glmVisionModel,
      messages: [
        {
          role: "system",
          content:
            'You are a strict game classifier. Answer ONLY with valid JSON, no markdown: {"game":"<game name or unknown>","is_gta":true|false}',
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: 'Which game is shown in this screenshot? Set is_gta=true ONLY if it is gameplay from the Grand Theft Auto series (GTA VI, GTA V, GTA Online, GTA RP). Games like Counter-Strike/CS2, Valorant, Fortnite, Call of Duty, Rust, PUBG, FIFA => is_gta=false. Menus/facecam-only/desktop screens => game:"unknown", is_gta=false.',
            },
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } },
          ],
        },
      ],
    });
    const raw: string = res?.choices?.[0]?.message?.content ?? "";
    const parsed = parseJsonBlock<{ game?: string; is_gta?: boolean }>(raw);
    if (parsed && typeof parsed.is_gta === "boolean") {
      return { isGta: parsed.is_gta, game: String(parsed.game ?? "unknown").slice(0, 40) };
    }
    return { isGta: false, game: "unparsable-answer" };
  } catch (err) {
    console.warn("[glm] game detection unavailable:", (err as Error).message);
    return { isGta: false, game: "detection-error" };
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
اكتب بالعربية الفصحى الجذابة (hype) — لا تستعمل اللهجات أو الدارجة أبداً. العنوان: بالعربية الفصحى ثم " | " ثم جملة إنجليزية قصيرة. الوصف بالعربية الفصحى.
أجب ONLY بصيغة JSON صحيحة، بلا markdown:
{"title":"فصحى + | + جملة إنجليزية، حد أقصى 100 حرف، جذاب","description":"بالعربية الفصحى، حد أقصى 500 حرف","hashtags":["#GTA6","..."]}
الهاشتاغات: 5-8، يجب دائما إضافة #GTA6 و #GTAVI، ومواضيعية مثل #Shorts #GamingClips #فيل #سباق.
من أهم القواعد: الهوك في أول 3 ثواني/كلمات، رقم أو اسم حقيقي بدل صفات غامضة، فجوة فضول (سؤال أو تويست) تجعل المشاهد لا يتوقف عن المشاهدة.`;

export async function generateMetadata(
  clipContext: string,
  settings: StudioSettings
): Promise<ClipMetadata | null> {
  if (!settings.aiEnabled) return null;
  try {
    const zai = await getClient();
    const lessonsBlock = buildLessonsPromptBlock();
    const res = await zai.chat.completions.create({
      model: settings.glmTextModel,
      messages: [
        { role: "system", content: METADATA_SYSTEM_PROMPT + lessonsBlock },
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

/**
 * Generic AI assistant chat — used by the Telegram control bot so the
 * owner can send AI commands from Telegram without opening the studio.
 * Degrades to null when AI is unavailable (caller replies with the error).
 */
export async function glmChat(
  prompt: string,
  settings: StudioSettings
): Promise<string | null> {
  if (!settings.aiEnabled) return null;
  try {
    const zai = await getClient();
    const res = await zai.chat.completions.create({
      model: settings.glmTextModel,
      messages: [
        {
          role: "system",
          content:
            "أنت مساعد AI داخل قناة GTA 6 Vibes AI Studio (قناة يوتيوب للشورتس). تجيب بالعربية الفصحى بإيجاز (أقل من 1200 حرف) إلا إذا طلب المستخدم لغة أخرى. تقدر تساعد في: أفكار عناوين، وصف، هاشتاغات، استراتيجية نشر، تحليل أداء، وأسئلة عامة عن القناة.",
        },
        { role: "user", content: prompt.slice(0, 4000) },
      ],
      temperature: 0.8,
    });
    return (res?.choices?.[0]?.message?.content ?? "").trim() || null;
  } catch (err) {
    console.warn("[glm] chat unavailable:", (err as Error).message);
    return null;
  }
}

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

const ROMANCE_METADATA_SYSTEM_PROMPT = `أنت كاتب العناوين والأوصاف لقناة "GTA VI Romance" — قناة متخصصة في اللقطات الرومانسية وقصص الحب في GTA 6.
اكتب كل شيء بالعربية الفصحى الرومانسية الجذابة (بلا دارجة) — العنوان بالفصحى ثم " | " ثم جملة إنجليزية قصيرة، والوصف بالفصحى.
أسلوبك: حنين، إحساس، قصص حب، لحظات لا تنسى — مع لمسة خيالية (هي علاقة لوكاس وجيسي مثلاً حسب المشهد).
أجب ONLY بصيغة JSON صحيحة، بلا markdown:
{"title":"فصحى + | + جملة إنجليزية، حد أقصى 100 حرف، رومانسي","description":"بالعربية الفصحى، حد أقصى 500 حرف","hashtags":["#GTARomance","..."]}
الهاشتاغات: 5-8، يجب دائما إضافة #GTARomance و #GTAVI، ومواضيعية مثل #Shorts #LoveStory #رومانسية #حب.`;

export async function generateRomanceMetadata(
  clipContext: string,
  settings: StudioSettings
): Promise<ClipMetadata | null> {
  if (!settings.aiEnabled) return null;
  try {
    const zai = await getClient();
    const lessonsBlock = buildLessonsPromptBlock();
    const res = await zai.chat.completions.create({
      model: settings.glmTextModel,
      messages: [
        { role: "system", content: ROMANCE_METADATA_SYSTEM_PROMPT + lessonsBlock },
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

/* ── GTA VI TIPS: comparison / glitch / mission / wow-content evaluation ── */

export async function evaluateTipsFrames(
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
        text: `Rate these ${frames.length} GTA 6 frames for TIPS/TUTORIAL value, 0-100 each. High = gameplay clearly showing a COMPARISON (GTA 6 vs GTA 5, side-by-side UI/graphics), a GLITCH/BUG (funny physics, floating cars, broken animations), or a MISSION/WALKTHROUGH moment (objective markers, map, tutorial prompts). Low = menus, loading screens, talking heads, static shots.`,
      },
    ];
    for (const f of frames) {
      const b64 = fs.readFileSync(f.framePath).toString("base64");
      content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } });
    }
    const res = await zai.chat.completions.createVision({
      model: settings.glmVisionModel,
      messages: [
        { role: "system", content: "أنت خبير GTA يقيّم قيمة المحتوى التعليمي والترفيهي للشورتس. أجب ONLY بصيغة JSON: {\"evaluations\":[{\"index\":0,\"score\":0,\"reason\":\"...\"}]}" },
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
    console.warn("[glm] tips evaluation unavailable:", (err as Error).message);
    return null;
  }
}

const TIPS_METADATA_SYSTEM_PROMPT = `أنت كاتب العناوين والأوصاف لقناة "GTA VI TIPS" — قناة تعليمية-ترفيهية عن GTA 6.
المحتوى: الفروقات بين GTA 6 و GTA 5، الكليتشات والباغات، شروحات المهام (كيفية أدائها)، الأسرار والأماكن.
قاعدة إلزامية: اكتب بالعربية الفصحى الواضحة فقط — ممنوع نهائياً الدارجة واللهجات المغربية (لا "كيفاش" ولا "شنو" ولا "فين" ولا "غادي" ولا "ديال" — استبدلها بـ"كيف"، "ماذا/ما هو"، "أين"، "سوف"، "خاص بـ"). العنوان بالفصحى ثم " | " ثم جملة إنجليزية قصيرة، والوصف بالفصحى.
أسلوبك: عملي، سريع، مباشر — كأنك تشرح لصديقك. استعمل أرقاماً وحقائق لا مبالغات فارغة.
أجب ONLY بصيغة JSON صحيحة، بلا markdown:
{"title":"فصحى + | + جملة إنجليزية، حد أقصى 60 حرف، فيه رقم أو فائدة","description":"بالعربية الفصحى، حد أقصى 500 حرف","hashtags":["#GTATips","..."]}
الهاشتاغات: 5-8، يجب دائما إضافة #GTATips و #GTAVI، ومواضيعية مثل #Shorts #GTAVS #كليتش #مهام.`;

export async function generateTipsMetadata(
  clipContext: string,
  settings: StudioSettings
): Promise<ClipMetadata | null> {
  if (!settings.aiEnabled) return null;
  try {
    const zai = await getClient();
    const res = await zai.chat.completions.create({
      model: settings.glmTextModel,
      messages: [
        { role: "system", content: TIPS_METADATA_SYSTEM_PROMPT },
        { role: "user", content: clipContext },
      ],
      temperature: 0.8,
    });
    const raw: string = res?.choices?.[0]?.message?.content ?? "";
    const parsed = parseJsonBlock<Partial<ClipMetadata>>(raw);
    if (parsed?.title) {
      return {
        title: String(parsed.title).slice(0, 100),
        description: String(parsed.description ?? "").slice(0, 500),
        hashtags: Array.isArray(parsed.hashtags)
          ? parsed.hashtags.slice(0, 8).map((h) => String(h))
          : ["#GTATips", "#GTAVI", "#Shorts", "#GTAVSGTAV", "#كليتش"],
      };
    }
    return null;
  } catch (err) {
    console.warn("[glm] tips metadata unavailable:", (err as Error).message);
    return null;
  }
}

export const FALLBACK_TIPS_METADATA: ClipMetadata = {
  title: "كيف تسجل رقماً قياسياً في GTA 6؟ | Record Setting Tips",
  description: "لحظة تعليمية من GTA 6 — فروقات، كليتشات وشروحات المهام — من قناة GTA VI TIPS.",
  hashtags: ["#GTATips", "#GTAVI", "#Shorts", "#GTAVSGTAV", "#كليتش"],
};

/* ── GTA 6 WILD: crazy / epic / funny moments evaluation (channel #4) ── */

export async function evaluateWildFrames(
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
        text: `Rate these ${frames.length} GTA 6 frames for WILD/ENTERTAINMENT value, 0-100 each. High = clearly showing a CRAZY moment: police chase / explosion / insane stunt jump / funny physics fail / car crash / WTF glitch chaos / character ragdoll / dramatic escape. Medium = intense action with visible gameplay movement (sprinting, driving fast, shooting). Low = menus, maps, loading screens, static walking, talking heads, calm driving with no action.`,
      },
    ];
    for (const f of frames) {
      const b64 = fs.readFileSync(f.framePath).toString("base64");
      content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } });
    }
    const res = await zai.chat.completions.createVision({
      model: settings.glmVisionModel,
      messages: [
        { role: "system", content: "أنت خبير محتوى فيرال يقيّم قيمة اللحظات المجنونة والمضحكة فالشورتس. أجب ONLY بصيغة JSON: {\"evaluations\":[{\"index\":0,\"score\":0,\"reason\":\"...\"}]}" },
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
    console.warn("[glm] wild evaluation unavailable:", (err as Error).message);
    return null;
  }
}

const WILD_METADATA_SYSTEM_PROMPT = `أنت كاتب العناوين والأوصاف لقناة متخصصة في GTA VI فقط (Shorts viral) — القناة لا تنشر أي شيء خارج GTA 6/GTA VI نهائياً.
المحتوى: اللحظات المضحكة والمجنونة من GTA 6 وGTA Online وGTA RP — فشل مضحك (fails)، مهارات خيالية، مطاردات شرطة، لحظات WTF، حظ لا يُصدق، لحظات ملحمية.
كل عنوان ووصف يجب أن يذكر GTA أو السياق (RP، Online، Vice City، Leonida...) حتى يكون واضحاً أن المحتوى من GTA VI.
الهاشتاغات دائماً GTA أولاً: #GTA6 #GTAVI #GTA6Gameplay #GTA ... ثم تابع كليب (#FunnyMoments #GTA6Fails #GTA6Clips).
اكتب بالعربية الفصحى الجذابة (بلا دارجة إطلاقاً) — العنوان بالفصحى ثم " | " ثم جملة إنجليزية قصيرة، والوصف بالفصحى.
أسلوبك: هوك قوي في أول 5 كلمات يخلق فضولاً أو صدمة، بلا كذب وبلا مبالغة فارغة. العنوان فيه كلمة قوية: مذهلة/مستحيل/صدمة/طريفة.
أجب ONLY بصيغة JSON صحيحة، بلا markdown:
{"title":"فصحى + | + جملة إنجليزية، حد أقصى 60 حرف، هوك فضولي","description":"بالعربية الفصحى، حد أقصى 500 حرف","hashtags":["#Shorts","#GTA6","..."]}
الهاشتاغات: 5-8، كلها مرتبطة بـGTA ومحتوى الكليب، مثل: #Shorts #GTA6 #GTAVI #GTA6Fails #GTA6Clips #GTAOnline #مذهل #فشل.`;

export async function generateWildMetadata(
  clipContext: string,
  settings: StudioSettings
): Promise<ClipMetadata | null> {
  if (!settings.aiEnabled) return null;
  try {
    const zai = await getClient();
    const res = await zai.chat.completions.create({
      model: settings.glmTextModel,
      messages: [
        { role: "system", content: WILD_METADATA_SYSTEM_PROMPT },
        { role: "user", content: clipContext },
      ],
      temperature: 0.85,
    });
    const raw: string = res?.choices?.[0]?.message?.content ?? "";
    const parsed = parseJsonBlock<Partial<ClipMetadata>>(raw);
    if (parsed?.title) {
      return {
        title: String(parsed.title).slice(0, 100),
        description: String(parsed.description ?? "").slice(0, 500),
        hashtags: Array.isArray(parsed.hashtags)
          ? parsed.hashtags.slice(0, 8).map((h) => String(h))
          : ["#Shorts", "#مجنونة", "#فشل", "#قيمنق", "#viral"],
      };
    }
    return null;
  } catch (err) {
    console.warn("[glm] wild metadata unavailable:", (err as Error).message);
    return null;
  }
}

export const FALLBACK_WILD_METADATA: ClipMetadata = {
  title: "لحظة مجنونة من GTA 6 لا تُنسى 💥 | Insane GTA 6 Moment",
  description: "لحظة مذهلة من GTA 6 — فشل مضحك، مهارات خيالية، وحظ لا يُصدق — شورتس كل يوم.",
  hashtags: ["#Shorts", "#GTA6", "#GTAVI", "#GTA6Clips", "#GTA6Fails", "#GamingShorts"],
};
