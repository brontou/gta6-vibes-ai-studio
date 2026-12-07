/**
 * Cut the TOP-N scored candidates of a video into vertical Shorts clips
 * (fast quality), create approved Clip rows — outside the full pipeline.
 * Usage: node scripts/cut-top6.mjs <videoId> [topN=6]
 */
import { PrismaClient } from "@prisma/client";
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

const db = new PrismaClient();
const videoId = process.argv[2];
const topN = Number(process.argv[3] ?? 6);
const CLIPS_DIR = "/home/z/my-project/storage/clips";
const THUMBS_DIR = "/home/z/my-project/storage/thumbnails";
for (const d of [CLIPS_DIR, THUMBS_DIR]) fs.mkdirSync(d, { recursive: true });

const esc = (t) => t.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");

const video = await db.video.findUnique({ where: { id: videoId } });
if (!video || !fs.existsSync(video.path)) { console.error("video/file missing"); process.exit(1); }
console.log("source:", video.path, "|", Math.round(video.durationSec) + "s");

const cands = await db.candidate.findMany({ where: { videoId }, orderBy: { finalScore: "desc" } });
console.log("candidates:", cands.length, "| top scores:", cands.slice(0, 10).map((c) => c.finalScore).join(", "));
// Greedy NON-OVERLAPPING selection: best score first, skip any candidate
// sharing time with an already-picked one (no duplicate-content Shorts).
const picked = [];
for (const c of cands) {
  if (picked.length >= topN) break;
  if (picked.some((p) => c.startSec < p.endSec && p.startSec < c.endSec)) continue;
  picked.push(c);
}
const chosen = picked.sort((a, b) => a.startSec - b.startSec);
console.log("chosen (non-overlapping):", chosen.map((c) => `${c.startSec.toFixed(0)}-${c.endSec.toFixed(0)}s(${c.finalScore})`).join(", "));

let done = 0;
for (const c of chosen) {
  const clipId = `${videoId}_${c.startSec.toFixed(0)}s`;
  const clipPath = `${CLIPS_DIR}/${clipId}.mp4`;
  const thumbPath = `${THUMBS_DIR}/${clipId}.jpg`;
  const dur = Math.max(1, c.endSec - c.startSec);
  const vf = [
    "scale=1080:1920:force_original_aspect_ratio=increase",
    "crop=1080:1920",
    `drawtext=text='${esc("GTA 6 VIBES")}':fontcolor=white@0.75:fontsize=44:x=w-tw-36:y=h-th-36:box=1:boxcolor=black@0.35:boxborderw=12`,
  ].join(",");
  const t0 = Date.now();
  try {
    execFileSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-ss", c.startSec.toFixed(2), "-t", dur.toFixed(2),
      "-i", video.path,
      "-vf", vf,
      "-preset", "veryfast", "-crf", "24",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart",
      clipPath,
    ], { timeout: 600_000 });
    // thumbnail at clip midpoint
    execFileSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-ss", (dur / 2).toFixed(2), "-i", clipPath,
      "-frames:v", "1", "-q:v", "3", thumbPath,
    ], { timeout: 60_000 });
    await db.clip.create({
      data: {
        videoId, startSec: c.startSec, endSec: c.endSec,
        path: clipPath, thumbPath,
        score: c.finalScore,
        status: "approved",
        title: `GTA 6 VIBES — أفضل لحظة #${done + 1} 🔥`,
        description: "أحسن لحظة من البث الحي — GTA 6 VIBES\n\n#Shorts #GTA6 #Gaming",
        hashtags: JSON.stringify(["Shorts", "GTA6", "Gaming", "Kick"]),
      },
    });
    done++;
    console.log(`✅ clip ${done}/${chosen.length} — ${c.startSec.toFixed(0)}s→${c.endSec.toFixed(0)}s (score ${c.finalScore}) in ${Math.round((Date.now() - t0) / 1000)}s`);
  } catch (e) {
    console.log(`❌ clip at ${c.startSec}s failed: ${String(e.message).slice(0, 150)}`);
  }
}

await db.video.update({ where: { id: videoId }, data: { status: "analyzed" } });
console.log(`\nDONE: ${done}/${chosen.length} approved clips ready for publishing`);
await db.$disconnect();
