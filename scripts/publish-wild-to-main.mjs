/**
 * Publish pending WILD clips directly to the MAIN channel via YouTube API.
 * Standalone script (bypasses the Next dev server / Turbopack panic).
 * Metadata: Arabic MSA + English only (per user instruction).
 * Usage: node scripts/publish-wild-to-main.mjs [count]
 */
import { PrismaClient } from "/home/z/my-project/node_modules/@prisma/client/index.js";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { basename } from "node:path";

const db = new PrismaClient({
  datasources: { db: { url: "file:/home/z/my-project/db/custom.db" } },
});

const KOFI = "☕ دعم القناة: https://ko-fi.com/brontou";
const CTA = "فيديو جديد كل يوم — اشترك الآن حتى لا يفوتك شيء 👀🔥";
const COUNT = Number(process.argv[2] || 4);

const TITLES = [
  (m) => `لحظة مذهلة من بث GTA 6 RP 😱 | Insane GTA 6 RP Moment`,
  (m) => `موقف مجنون في GTA 6 من البث المباشر 🔥 | Crazy GTA 6 Moment`,
  (m) => `فشل مضحك في GTA 6 لا يُنسى 😂 | Funniest GTA 6 Fails`,
  (m) => `شاهد ما حدث في GTA 6 في الدقيقة ${Math.floor(m.start / 60) + 1} 😱 | You Wont Believe This`,
];
const HASHTAGS = ["#Shorts", "#GTA6", "#GTAVI", "#GTA6Gameplay", "#GTA6Clips", "#GTA6Fails", "#GTA6Vibes", "#GTAOnline", "#GamingShorts", "#Viral"];

async function accessToken(settings) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: settings.ytClientId,
      client_secret: settings.ytClientSecret,
      refresh_token: settings.ytRefreshToken,
      grant_type: "refresh_token",
    }),
  });
  const j = await res.json();
  if (!j.access_token) throw new Error("token refresh failed: " + JSON.stringify(j));
  return j.access_token;
}

async function uploadVideo(token, filePath, title, description, tags) {
  const size = (await stat(filePath)).size;
  const meta = {
    snippet: { title: title.slice(0, 100), description: description.slice(0, 4900), tags: tags.slice(0, 25), categoryId: "20" },
    status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
  };
  const init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(size),
      "X-Upload-Content-Type": "video/mp4",
    },
    body: JSON.stringify(meta),
  });
  const loc = init.headers.get("location");
  if (!loc) throw new Error("resumable init failed: " + init.status + " " + (await init.text()).slice(0, 300));
  const buf = await readFile(filePath);
  const up = await fetch(loc, {
    method: "PUT",
    headers: { "Content-Length": String(size), "Content-Type": "video/mp4" },
    body: buf,
  });
  const j = await up.json();
  if (!j.id) throw new Error("upload failed: " + up.status + " " + JSON.stringify(j).slice(0, 300));
  return j.id;
}

const rows = await db.setting.findMany();
const settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));

const clips = (await db.wildClip.findMany({
  where: { youtubeId: null, status: { not: "rejected" } },
  orderBy: { score: "desc" },
  take: COUNT * 3,
})).filter((c) => c.path && c.path.length > 0).slice(0, COUNT);
if (clips.length === 0) { console.log("no pending wild clips"); process.exit(0); }

/* ── 🔒 HARD GATE: GTA VI ONLY (fail-closed) ─────────────────────────
 * Mirrors assertGtaBeforePublish() from src/lib/wild.ts + detectGameInFrame()
 * from src/lib/glm.ts: extract a frame, ask GLM-4.6v to classify the game.
 * Any detection error / unparsable answer => isGta=false => NO publish. */
import { execFile } from "node:child_process";
import ZAI from "z-ai-web-dev-sdk";

function extractFrame(clipPath, atSec, outJpg) {
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", String(atSec), "-i", clipPath, "-frames:v", "1", "-q:v", "3", "-y", outJpg], { timeout: 60_000 }, (err) => (err ? reject(err) : resolve()));
  });
}

async function gateIsGta(clipPath, settings) {
  const tmpDir = "/home/z/my-project/storage/tmp";
  mkdirSync(tmpDir, { recursive: true });
  const framePath = `${tmpDir}/${basename(clipPath).replace(/\.mp4$/, "")}_gate.jpg`;
  try {
    try { await extractFrame(clipPath, 15, framePath); }
    catch { await extractFrame(clipPath, 2, framePath); }
    if (!existsSync(framePath)) return { isGta: false, game: "no-frame" };
    const zai = await ZAI.create();
    const b64 = readFileSync(framePath).toString("base64");
    const res = await zai.chat.completions.createVision({
      model: settings.glmVisionModel || "glm-4.6v",
      messages: [
        { role: "system", content: 'You are a strict game classifier. Answer ONLY with valid JSON, no markdown: {"game":"<game name or unknown>","is_gta":true|false}' },
        { role: "user", content: [
          { type: "text", text: 'Which game is shown in this screenshot? Set is_gta=true ONLY if it is gameplay from the Grand Theft Auto series (GTA VI, GTA V, GTA Online, GTA RP). Games like Counter-Strike/CS2, Valorant, Fortnite, Call of Duty, Rust, PUBG, FIFA => is_gta=false. Menus/facecam-only/desktop screens => game:"unknown", is_gta=false.' },
          { type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } },
        ] },
      ],
    });
    const raw = res?.choices?.[0]?.message?.content ?? "";
    const mm = raw.match(/\{[\s\S]*\}/);
    const parsed = mm ? JSON.parse(mm[0]) : null;
    if (parsed && typeof parsed.is_gta === "boolean") return { isGta: parsed.is_gta, game: String(parsed.game ?? "unknown").slice(0, 40) };
    return { isGta: false, game: "unparsable-answer" };
  } catch (e) {
    console.log("  gate-error (fail-closed):", (e?.message || "").slice(0, 120));
    return { isGta: false, game: "detection-error" };
  } finally {
    rmSync(framePath, { force: true });
  }
}

const token = await accessToken(settings);
console.log("token OK");

let n = 0;
// country targeting: source creator's audience country → dedicated hashtags
// (top viewer geos: Iraq 23%, Algeria 15%, Saudi 14%, Morocco home base)
const CHANNEL_COUNTRY = {
  yassplay: ["#المغرب", "#قراند_المغرب", "#GTAVI_Morocco"],
  yassplaystv: ["#المغرب", "#قراند_المغرب", "#GTAVI_Morocco"],
  lamouriilyes: ["#الجزائر", "#قراند_الجزائر", "#GTAVI_Algeria"],
  frl: ["#الجزائر", "#قراند_الجزائر", "#GTAVI_Algeria"],
  saudcast: ["#السعودية", "#قراند_السعودية", "#GTAVI_Saudi"],
  firas: ["#العراق", "#قراند_العراق", "#GTAVI_Iraq"],
  mamkalo: ["#العراق", "#قراند_العراق", "#GTAVI_Iraq"],
  absi: ["#الأردن", "#قراند_العرب", "#GTAVI_Arabic"],
  i1mila: ["#قراند_العرب", "#GTAVI_Arabic"],
};
for (const c of clips) {
  n++;
  const m = { start: c.startSec };
  const title = TITLES[(n - 1) % TITLES.length](m);
  // resolve file: original path first, then TCSE restored copy
  let filePath = c.path;
  if (!existsSync(filePath)) {
    const tg = await db.telegramClip.findUnique({ where: { clipKind_clipId: { clipKind: "wild", clipId: c.id } } });
    if (tg?.restoredPath && existsSync(tg.restoredPath)) filePath = tg.restoredPath;
  }
  if (!existsSync(filePath)) { console.log("SKIP (file missing):", c.id); n--; continue; }
  console.log(`GATE check #${n}:`, c.id.slice(-6), "score:", c.score, "| file:", basename(filePath));
  const gate = await gateIsGta(filePath, settings);
  console.log(`  gate => isGta: ${gate.isGta} | game: ${gate.game}`);
  if (!gate.isGta) {
    const technical = ["detection-error", "no-frame", "unparsable-answer"].includes(gate.game);
    if (technical) {
      // infrastructure failure — do NOT poison the clip, just skip (retry later)
      console.log("SKIP (gate technical error):", c.id, "=>", gate.game);
    } else {
      // 🔒 HARD RULE: never publish non-GTA content. Mark rejected so it never retries.
      await db.wildClip.update({ where: { id: c.id }, data: { status: "rejected" } }).catch(() => undefined);
      console.log("BLOCKED (GATE-ماشي-GTA):", c.id, "=>", gate.game);
    }
    n--;
    continue;
  }
  let chan = "";
  try {
    const v = await db.video.findUnique({ where: { id: c.videoId } });
    chan = ((v?.sourceUrl || "").match(/(?:kick\.com|twitch\.tv)\/([^/]+)/i)?.[1] || "").toLowerCase();
  } catch { /* ignore */ }
  const cTags = CHANNEL_COUNTRY[chan] || [];
  const tags = [...cTags, ...HASHTAGS.filter((t) => !cTags.includes(t))];
  const description = `${CTA}\n${KOFI}\n\n${tags.join(" ")}`;
  try {
    const ytId = await uploadVideo(token, filePath, title, description, tags.map((t) => t.replace(/^#/, "")));
    await db.wildClip.update({ where: { id: c.id }, data: { youtubeId: ytId, publishedAt: new Date(), scheduledAt: null, status: "approved", title, hashtags: JSON.stringify(tags) } });
    console.log("PUBLISHED:", ytId, "|", title, "| tags:", chan || "?");
  } catch (e) {
    console.log("FAILED:", c.id, e.message);
  }
}
process.exit(0);
