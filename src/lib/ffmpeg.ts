import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fs from "fs";

const execFileAsync = promisify(execFile);

export const STORAGE_ROOT = process.env.STORAGE_ROOT || path.join(process.cwd(), "storage");
export const UPLOADS_DIR = path.join(STORAGE_ROOT, "uploads");
export const FRAMES_DIR = path.join(STORAGE_ROOT, "frames");
export const CLIPS_DIR = path.join(STORAGE_ROOT, "clips");
export const THUMBS_DIR = path.join(STORAGE_ROOT, "thumbnails");
export const TMP_DIR = path.join(STORAGE_ROOT, "tmp");

export function ensureStorageDirs() {
  for (const dir of [STORAGE_ROOT, UPLOADS_DIR, FRAMES_DIR, CLIPS_DIR, THUMBS_DIR, TMP_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

const FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;

async function run(bin: string, args: string[], timeoutMs = FFMPEG_TIMEOUT_MS) {
  return execFileAsync(bin, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
}

export interface ProbeInfo {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
}

export async function probeVideo(filePath: string): Promise<ProbeInfo> {
  const { stdout } = await run("ffprobe", [
    "-v", "error",
    "-print_format", "json",
    "-show_format", "-show_streams",
    filePath,
  ]);
  const data = JSON.parse(stdout);
  const v = (data.streams ?? []).find((s: { codec_type?: string }) => s.codec_type === "video");
  if (!v) throw new Error("No video stream found in file");
  const fpsRaw: string = v.avg_frame_rate ?? "30/1";
  const [num, den] = fpsRaw.split("/").map(Number);
  const fps = den ? num / den : num || 30;
  return {
    durationSec: parseFloat(data.format?.duration ?? "0") || 0,
    width: v.width ?? 0,
    height: v.height ?? 0,
    fps: Math.round(fps * 100) / 100,
  };
}

/**
 * Scene-change detection. Returns timestamps (seconds) where the scene
 * score exceeds the threshold. Falls back to fixed 5s intervals when
 * the filter finds nothing (e.g. static test sources).
 */
export async function detectScenes(filePath: string, threshold: number, durationSec: number): Promise<number[]> {
  try {
    const { stderr } = await run("ffmpeg", [
      "-hide_banner", "-nostats",
      "-i", filePath,
      "-vf", `select='gt(scene,${threshold})',showinfo`,
      "-f", "null", "-",
    ], 15 * 60 * 1000);
    const times: number[] = [];
    const re = /pts_time:([\d.]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(stderr)) !== null) times.push(parseFloat(m[1]));
    if (times.length > 0) return [0, ...times];
  } catch (err) {
    // ffmpeg exits non-zero on -f null sometimes; parse what we have
    const e = err as { stderr?: string };
    if (e.stderr) {
      const times: number[] = [];
      const re = /pts_time:([\d.]+)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(e.stderr)) !== null) times.push(parseFloat(m[1]));
      if (times.length > 0) return [0, ...times];
    }
  }
  // Fallback: fixed intervals
  const fallback: number[] = [];
  for (let t = 0; t < durationSec; t += 5) fallback.push(t);
  return fallback;
}

export async function extractFrame(filePath: string, tSec: number, outPath: string): Promise<void> {
  await run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", tSec.toFixed(2), "-i", filePath,
    "-frames:v", "1", "-q:v", "3", outPath,
  ], 120 * 1000);
}

/**
 * Lightweight frame statistics (brightness mean/std + edge proxy) computed
 * from a downscaled grayscale raw dump — used for heuristic scoring.
 */
export async function frameStats(framePath: string): Promise<{ brightness: number; contrast: number }> {
  const { stdout } = await run("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-i", framePath,
    "-vf", "scale=64:36,format=gray",
    "-f", "rawvideo", "-pix_fmt", "gray", "-",
  ], 60 * 1000);
  const buf = Buffer.from(stdout);
  if (!buf.length) return { brightness: 0.5, contrast: 0.1 };
  let sum = 0, sumSq = 0;
  for (const b of buf) { sum += b; sumSq += b * b; }
  const n = buf.length;
  const mean = sum / n;
  const variance = sumSq / n - mean * mean;
  return {
    brightness: mean / 255,
    contrast: Math.sqrt(Math.max(variance, 0)) / 255,
  };
}

function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\u2019") // replace straight quotes with typographic ones
    .replace(/%/g, "\\%");
}

const QUALITY_ARGS: Record<string, string[]> = {
  fast: ["-preset", "veryfast", "-crf", "26"],
  balanced: ["-preset", "medium", "-crf", "21"],
  high: ["-preset", "slow", "-crf", "18"],
};

export interface CutOptions {
  srcPath: string;
  startSec: number;
  endSec: number;
  outPath: string;
  watermarkText: string;
  outputWidth: number;
  outputHeight: number;
  quality: "fast" | "balanced" | "high";
  subtitlesPath?: string | null;
  /** "crop" = zoom-crop center (default) · "blur" = fit_blur full frame over blurred bg
   *  (recipe from clips-studio cropper.py — keeps the whole HUD/gameplay visible) */
  framing?: "crop" | "blur";
}

/**
 * Cut a clip and reframe it to vertical 9:16 (1080x1920) with a branding
 * watermark overlay. Center-crops, scales to target resolution, burns the
 * watermark into the bottom-right corner, copies quality settings and adds
 * faststart for web streaming. Audio is re-encoded to AAC.
 */
export async function cutVerticalClip(opts: CutOptions): Promise<void> {
  const duration = Math.max(1, opts.endSec - opts.startSec);
  const W = opts.outputWidth, H = opts.outputHeight;
  const isAss = (opts.subtitlesPath ?? "").endsWith(".ass");
  const fontsDir = path.join(process.cwd(), "public", "fonts");
  const subFilter = opts.subtitlesPath
    ? `subtitles='${escapeDrawtext(opts.subtitlesPath)}'${isAss ? `:fontsdir='${escapeDrawtext(fontsDir)}'` : ":force_style='Fontsize=18,Alignment=2'"}`
    : null;
  const wmFilter = `drawtext=text='${escapeDrawtext(opts.watermarkText)}':fontcolor=white@0.75:fontsize=44:x=w-tw-36:y=h-th-36:box=1:boxcolor=black@0.35:boxborderw=12`;

  let inputArgs: string[];
  if (opts.framing === "blur") {
    // fit_blur (clips-studio cropper.py): whole frame fitted over a blurred
    // zoomed background — zero stretching, full HUD visibility.
    const bg = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=12[bg]`;
    const fg = `[0:v]scale=${W}:-2[fg]`;
    const over = `[bg][fg]overlay=(W-w)/2:(H-h)/2[base]`;
    const nodes = [bg, fg, over];
    let label = "[base]";
    if (subFilter) {
      nodes.push(`${label}${subFilter}[s]`);
      label = "[s]";
    }
    nodes.push(`${label}${wmFilter}[vout]`);
    inputArgs = [
      "-ss", opts.startSec.toFixed(2),
      "-t", duration.toFixed(2),
      "-i", opts.srcPath,
      "-filter_complex", nodes.join(";"),
      "-map", "[vout]",
    ];
  } else {
    const vf: string[] = [
      `scale=${W}:${H}:force_original_aspect_ratio=increase`,
      `crop=${W}:${H}`,
    ];
    if (subFilter) vf.push(subFilter);
    vf.push(wmFilter);
    inputArgs = [
      "-ss", opts.startSec.toFixed(2),
      "-t", duration.toFixed(2),
      "-i", opts.srcPath,
      "-vf", vf.join(","),
    ];
  }
  await run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    ...inputArgs,
    ...QUALITY_ARGS[opts.quality] ?? QUALITY_ARGS.balanced,
    "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k",
    "-movflags", "+faststart",
    opts.outPath,
  ]);
}

export async function extractThumbnail(clipPath: string, outPath: string): Promise<void> {
  const probe = await probeVideo(clipPath);
  const mid = Math.max(0.5, probe.durationSec / 2);
  await extractFrame(clipPath, mid, outPath);
}

/** Generate a synthetic gameplay-style test video (for the MVP demo). */
export async function generateTestVideo(outPath: string, seconds = 45, width = 854, height = 480): Promise<void> {
  await run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=duration=${seconds}:size=${width}x${height}:rate=15`,
    "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "96k", "-shortest",
    outPath,
  ], 5 * 60 * 1000);
}

export async function sha256File(filePath: string): Promise<string> {
  const { createHash } = await import("crypto");
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}
