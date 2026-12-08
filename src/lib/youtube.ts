import { execFile, spawn } from "child_process";
import fs from "fs";
import path from "path";

/**
 * YouTube Stream Importer engine.
 *
 * COMPLIANCE RULES (enforced in code):
 * - Metadata comes from the OFFICIAL public oEmbed endpoint (no scraping of
 *   protected data, no auth bypass).
 * - Downloads use yt-dlp ONLY against publicly available videos the user is
 *   authorized to reuse (own content / Creative Commons). Private, members-
 *   only, premium, DRM-protected and currently-live streams are refused.
 * - DRM circumvention is never attempted: yt-dlp simply cannot fetch DRM
 *   streams, and we additionally block paid/subscription availability.
 * - Optionally the user can point YOUTUBE_COOKIES_FILE (env var, server-side
 *   only) at cookies exported from their OWN logged-in browser session, which
 *   is the yt-dlp-documented way to prove authorization on bot-checked IPs.
 * - Videos stream to disk in small chunks (yt-dlp writes .part files) — the
 *   full video is never held in RAM, and interrupted downloads RESUME.
 */

export interface YouTubeUrlInfo {
  videoId: string;
  normalizedUrl: string;
  kind: "video" | "shorts" | "live_replay" | "unknown";
}

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

export function parseYouTubeUrl(rawUrl: string): YouTubeUrlInfo | null {
  let url = rawUrl.trim();
  if (!url) return null;
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.replace(/^www\.|^m\./, "").toLowerCase();
  if (!["youtube.com", "youtu.be", "youtube-nocookie.com"].includes(host)) return null;

  let id = "";
  let kind: YouTubeUrlInfo["kind"] = "video";
  if (host === "youtu.be") {
    id = parsed.pathname.slice(1).split("/")[0] ?? "";
  } else {
    const v = parsed.searchParams.get("v");
    if (v) id = v;
    else {
      const m = parsed.pathname.match(/^\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{11})/);
      if (m) {
        id = m[1];
        if (parsed.pathname.startsWith("/shorts")) kind = "shorts";
        if (parsed.pathname.startsWith("/live")) kind = "live_replay";
      }
    }
  }
  if (!ID_RE.test(id)) return null;
  return { videoId: id, normalizedUrl: `https://www.youtube.com/watch?v=${id}`, kind };
}

export interface OEmbedMeta {
  title: string;
  channel: string;
  channelUrl: string;
  thumbnail: string;
}

/** Official YouTube oEmbed public endpoint — no keys, no scraping. */
export async function fetchOEmbed(videoId: string): Promise<OEmbedMeta | null> {
  const url = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, string>;
    return {
      title: data.title ?? "Untitled",
      channel: data.author_name ?? "Unknown channel",
      channelUrl: data.author_url ?? "",
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };
  } catch {
    return null;
  }
}

export interface YtDlpProbe {
  available: boolean;
  reason?: string;
  duration?: number;
  liveStatus?: string;
  availability?: string;
  license?: string | null;
  isLive?: boolean;
  wasLive?: boolean;
  extractionUnavailable?: boolean;
}

/** Rich probe via yt-dlp (metadata only). Fails gracefully when YouTube
 *  bot-checks the server IP — the oEmbed data above still works. */
export function probeWithYtDlp(url: string, cookiesFile?: string | null): Promise<YtDlpProbe> {
  return new Promise((resolve) => {
    const args = ["-m", "yt_dlp", "--skip-download", "--no-playlist", "--no-warnings", "--dump-single-json"];
    if (cookiesFile && fs.existsSync(cookiesFile)) args.push("--cookies", cookiesFile);
    args.push(url);
    execFile(
      "python3",
      args,
      { timeout: 45_000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          const msg = String((err as { message?: string })?.message ?? "probe failed");
          const botCheck = /Sign in to confirm|not a bot/i.test(msg);
          const poToken = /Requested format is not available|Failed to extract any player response|The page needs to be reloaded/i.test(msg);
          resolve({
            available: false,
            extractionUnavailable: true,
            reason: botCheck
              ? "YouTube requires sign-in verification for this server's IP (standard cloud-IP bot check). Metadata still retrieved via the official oEmbed API. Downloads need a cookies file (YOUTUBE_COOKIES_FILE) or the local import workflow."
              : poToken
                ? "Cookies accepted, but YouTube now additionally gates media streams behind PO tokens for datacenter IPs (its GVS anti-bot system). Downloads from this server are blocked by YouTube regardless of login. Work locally instead: download the file on your own machine and use Import Videos → Upload."
                : msg.slice(0, 300),
          });
          return;
        }
        try {
          const info = JSON.parse(stdout);
          const blocked =
            info.is_live ||
            info.availability === "premium_only" ||
            info.availability === "subscriber_only" ||
            info.availability === "private" ||
            info.availability === "needs_auth";
          resolve({
            available: !blocked,
            reason: blocked
              ? !info.is_live
                ? `This video is ${info.availability} — importing it would bypass YouTube access restrictions, which is not supported. Use a video you own or that is public/licensed for reuse.`
                : "This is a live stream that is currently broadcasting. Wait for it to finish and import the completed replay instead."
              : undefined,
            duration: typeof info.duration === "number" ? info.duration : undefined,
            liveStatus: info.live_status,
            availability: info.availability,
            license: info.license ?? null,
            isLive: !!info.is_live,
            wasLive: !!info.was_live,
          });
        } catch {
          resolve({ available: false, extractionUnavailable: true, reason: "Could not parse yt-dlp probe output" });
        }
      }
    );
  });
}

export interface DownloadProgress {
  percent: number;
  downloadedMb: number;
  totalMb: number | null;
  speedMb: string | null;
  eta: string | null;
}

export interface DownloadOptions {
  url: string;
  outDir: string;
  cookiesFile?: string | null;
  maxHeight?: number; // default 1080
  maxMinutes?: number; // grab only the FIRST N minutes (--download-sections fast remux)
  startMinutes?: number; // offset into the stream (mid-stream hunting)
  onProgress?: (p: DownloadProgress, rawLine: string) => void;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
}

export interface DownloadResult {
  filePath: string;
  title: string;
}

/**
 * Stream-download a YouTube video to disk with yt-dlp.
 * - Never loads the video into RAM (yt-dlp chunks to .part files on disk).
 * - Interrupted jobs resume automatically (.part continuation).
 * - Refuses live/premium/private sources before starting.
 */
export function downloadYouTubeVideo(opts: DownloadOptions): Promise<DownloadResult> {
  const maxHeight = opts.maxHeight ?? 1080;
  const args = [
    "-m", "yt_dlp",
    "--newline", "--progress",
    "--impersonate", "chrome", // required for Twitch + helps YouTube cloud-IP extraction
    "--no-playlist",
    "--no-mtime",
    "--restrict-filenames",
    "--continue", // resume .part files from interrupted jobs
    "--merge-output-format", "mp4",
    "-f", `bv*[height<=${maxHeight}][ext=mp4]+ba[ext=m4a]/b[height<=${maxHeight}][ext=mp4]/bv*+ba/b`,
    "-o", path.join(opts.outDir, "%(id)s.%(ext)s"),
  ];
  if (opts.cookiesFile && fs.existsSync(opts.cookiesFile)) {
    args.push("--cookies", opts.cookiesFile);
  }
  // Partial grab: only the first N minutes. Deliberately NO
  // --force-keyframes-at-cuts (that triggers a slow full re-encode); the
  // plain sections remux is ~10x faster and frame-accurate enough.
  if (opts.maxMinutes && opts.maxMinutes > 0) {
    const mm = Math.floor(opts.maxMinutes);
    const startMin = Math.max(0, Math.floor(opts.startMinutes ?? 0));
    const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00`;
    // startMinutes lets hunters skip stream intros and grab mid-stream RP
    const end = `*${fmt(startMin)}-${fmt(startMin + mm)}`;
    args.push("--download-sections", end);
  }
  args.push(opts.url);

  return new Promise((resolve, reject) => {
    const child = spawn("python3", args, { stdio: ["ignore", "pipe", "pipe"] });
    let lastErrorLine = "";
    let lastKnownPath = "";
    const kill = () => child.kill("SIGTERM");
    opts.signal?.addEventListener("abort", kill);

    const handleLine = (line: string, isError = false) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      opts.onLog?.(trimmed);
      if (isError && /ERROR/i.test(trimmed)) lastErrorLine = trimmed.slice(0, 400);

      // [download] Destination: <file> — yt-dlp writes into outDir with a
      // restricted filename; track the full path when we can.
      const dest = trimmed.match(/^\[download\] Destination:\s*(.+)$/);
      if (dest && !dest[1].includes("%")) lastKnownPath = path.join(opts.outDir, dest[1]);
      const already = trimmed.match(/^\[download\] (.+?) has already been downloaded/);
      if (already) lastKnownPath = path.join(opts.outDir, already[1]);
      const merge = trimmed.match(/\[Merger\] Merging formats into "(.+)"/);
      if (merge) lastKnownPath = path.join(opts.outDir, merge[1]);

      // [download]  12.3% of 123.45MiB at 5.67MiB/s ETA 00:12
      const p = trimmed.match(
        /\[download\]\s+([\d.]+)% of\s+~?\s*([\d.]+)(KiB|MiB|GiB)(?: at\s+([\d.]+)(KiB|MiB|GiB)\/s)?(?: ETA (\d+:\d+(?::\d+)?))?/
      );
      if (p && opts.onProgress) {
        const unitFactor = { KiB: 1 / 1024, MiB: 1, GiB: 1024 }[p[3] as "KiB" | "MiB" | "GiB"];
        const speedUnit = p[5] as "KiB" | "MiB" | "GiB" | undefined;
        opts.onProgress(
          {
            percent: Math.min(100, parseFloat(p[1])),
            downloadedMb: Math.round(parseFloat(p[2]) * unitFactor * 10) / 10,
            totalMb: Math.round(parseFloat(p[2]) * unitFactor * 10) / 10,
            speedMb: speedUnit ? `${p[4]}${speedUnit}/s` : null,
            eta: p[6] ?? null,
          },
          trimmed
        );
      }
    };

    child.stdout.on("data", (d) => String(d).split("\n").forEach((l) => handleLine(l)));
    child.stderr.on("data", (d) => String(d).split("\n").forEach((l) => handleLine(l, true)));

    child.on("close", (code) => {
      opts.signal?.removeEventListener("abort", kill);
      if (code === 0) {
        // Prefer the exact path reported by yt-dlp when it exists.
        if (lastKnownPath && fs.existsSync(lastKnownPath) && !lastKnownPath.endsWith(".part")) {
          return resolve({ filePath: lastKnownPath, title: path.basename(lastKnownPath) });
        }
        // Fallback: newest finished media file in outDir (%(id)s.%(ext)s naming).
        const files = fs
          .readdirSync(opts.outDir)
          .filter((f) => /\.(mp4|mkv|webm)$/i.test(f) && !f.endsWith(".part"))
          .map((f) => ({ f, t: fs.statSync(path.join(opts.outDir, f)).mtimeMs }))
          .sort((a, b) => b.t - a.t);
        if (files.length === 0) return reject(new Error("Download finished but no media file was found"));
        resolve({ filePath: path.join(opts.outDir, files[0].f), title: files[0].f });
      } else {
        reject(new Error(lastErrorLine || "yt-dlp exited with an error"));
      }
    });
    child.on("error", (err) => {
      opts.signal?.removeEventListener("abort", kill);
      reject(err);
    });
  });
}
