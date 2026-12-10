import { exec } from "child_process";
import { promisify } from "util";
import { execFile, spawn } from "child_process";
import fs from "fs";
import path from "path";

const execAsync = promisify(exec);

/**
 * Kick.com source parsing + metadata probe (VODs, clips, live channels).
 * Downloads themselves reuse the generic yt-dlp downloader in youtube.ts.
 *
 * Kick notes (why plain yt-dlp often fails on cloud IPs):
 * - kick.com sits behind Cloudflare; datacenter IPs (Railway, AWS…) get 403 /
 *   challenge pages, so yt-dlp's Kick extractor frequently dies at the probe.
 * - Fix strategy: (1) talk to Kick's PUBLIC API v2 with browser-like headers
 *   for metadata + the raw HLS playback_url, (2) fall back to yt-dlp with
 *   browser headers + optional KICK_COOKIES_FILE (cookies exported from the
 *   user's own logged-in browser — same policy as YOUTUBE_COOKIES_FILE).
 * - For live recording we feed the raw m3u8 to yt-dlp, skipping the fragile
 *   extractor entirely when the API answers.
 */

export interface KickSource {
  kind: "vod" | "clip" | "live";
  channel: string;
  id: string; // vod uuid / clip id / channel name for live
  normalizedUrl: string;
}

const KICK_HOST = /^https?:\/\/(www\.)?kick\.com\//i;

export function parseKickUrl(rawUrl: string): KickSource | null {
  if (!KICK_HOST.test(rawUrl)) return null;
  const url = rawUrl.split("?")[0].replace(/\/+$/, "");
  const vod = url.match(/^https?:\/\/(?:www\.)?kick\.com\/([\w-]+)\/videos\/([\w-]+)$/i);
  if (vod) return { kind: "vod", channel: vod[1], id: vod[2], normalizedUrl: url };
  const clip = url.match(/^https?:\/\/(?:www\.)?kick\.com\/([\w-]+)\/clips\/([\w-]+)$/i);
  if (clip) return { kind: "clip", channel: clip[1], id: clip[2], normalizedUrl: url };
  const live = url.match(/^https?:\/\/(?:www\.)?kick\.com\/([\w-]+)$/i);
  if (live) return { kind: "live", channel: live[1], id: live[1], normalizedUrl: url };
  return null;
}

// ── Browser-like headers: Kick/Cloudflare reject python-ish clients ──
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function kickCookiesFile(): string | null {
  const f = process.env.KICK_COOKIES_FILE ?? null;
  return f && fs.existsSync(f) ? f : null;
}

/** yt-dlp args shared by every Kick call (browser-like + optional cookies). */
function kickYtDlpBaseArgs(): string[] {
  const args = [
    "--user-agent", BROWSER_UA,
    "--add-header", "Referer:https://kick.com/",
    "--add-header", "Origin:https://kick.com",
    "--add-header", "Accept-Language:en-US,en;q=0.9,ar;q=0.8",
    "--impersonate", "chrome", // Cloudflare 403 fix — verified working
  ];
  const cookies = kickCookiesFile();
  if (cookies) args.push("--cookies", cookies);
  return args;
}

// ── Kick PUBLIC API v2 (no auth) — metadata + live playback URL ──

interface KickApiChannel {
  // Kick now returns the channel object at TOP level; older builds wrapped it
  // in { channel: {...} } — we normalize both in fetchKickApi().
  slug?: string;
  // LIVE playback URL lives at the TOP level of the response
  // (livestream.playback_url no longer exists in the new API).
  playback_url?: string;
  livestream?: {
    session_title?: string;
    slug?: string;
    playback_url?: string; // old API location, kept as fallback
    thumbnail?: { url?: string };
    is_live?: boolean;
    duration?: number;
  } | null;
  user?: { username?: string };
  recent_vods?: Array<{
    uuid?: string;
    session_title?: string;
    duration?: number;
    created_at?: string;
    thumbnail?: { url?: string };
  }>;
  recent_clips?: Array<{ id?: string; title?: string; playback_url?: string }>;
}

/**
 * Kick API v2 via curl subprocess.
 * WHY curl and not fetch(): Cloudflare fingerprints TLS handshakes — Node's
 * undici client gets a 403 challenge even with perfect browser headers, while
 * curl's TLS fingerprint passes on most IPs (verified 2026-11).
 */
function curlKickApi(channelSlug: string): Promise<(KickApiChannel & { channel?: KickApiChannel }) | null> {
  return new Promise((resolve) => {
    const url = `https://kick.com/api/v2/channels/${encodeURIComponent(channelSlug)}`;
    execFile(
      "curl",
      [
        "-s", "--max-time", "15", "-L",
        "-H", `User-Agent: ${BROWSER_UA}`,
        "-H", "Accept: application/json",
        "-H", "Referer: https://kick.com/",
        "-H", "Accept-Language: en-US,en;q=0.9",
        url,
      ],
      { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) return resolve(null);
        try {
          resolve(JSON.parse(String(stdout)) as KickApiChannel & { channel?: KickApiChannel });
        } catch {
          resolve(null); // HTML challenge page or empty body
        }
      }
    );
  });
}

function normalizeKickChannel(
  raw: (KickApiChannel & { channel?: KickApiChannel }) | null
): KickApiChannel | null {
  if (!raw) return null;
  // Normalize: old API wrapped the channel in `.channel`, new one is top-level.
  if (raw.channel && typeof raw.channel === "object" && (raw.channel.slug || raw.channel.livestream !== undefined)) {
    return raw.channel;
  }
  return raw.slug || raw.livestream !== undefined || raw.playback_url ? raw : null;
}

async function fetchKickApi(channelSlug: string): Promise<KickApiChannel | null> {
  // 1) curl first — passes Cloudflare's TLS fingerprint where undici fails.
  const viaCurl = normalizeKickChannel(await curlKickApi(channelSlug));
  if (viaCurl) return viaCurl;
  // 2) Node fetch fallback (works on IPs where Cloudflare is lenient).
  try {
    const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(channelSlug)}`, {
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept": "application/json",
        "Referer": "https://kick.com/",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as KickApiChannel & { channel?: KickApiChannel };
    return normalizeKickChannel(raw);
  } catch {
    return null;
  }
}

export interface KickPlayback {
  ok: boolean;
  playbackUrl?: string; // raw HLS m3u8
  title?: string;
  thumbnail?: string | null;
  reason?: string;
}

/**
 * Resolve the raw HLS playback URL for a Kick source via the public API.
 * Works for live channels and VODs/clips that the API still exposes.
 * This bypasses yt-dlp's fragile Kick extractor (and its Cloudflare blocks).
 */
export async function resolveKickPlayback(src: KickSource): Promise<KickPlayback> {
  const api = await fetchKickApi(src.channel);
  const ch = api;
  if (!ch) {
    return { ok: false, reason: "Kick API ما جاوبتش (Cloudflare حاجب السرفور) — جرب cookies ولا yt-dlp محلياً" };
  }
  if (src.kind === "live") {
    const ls = ch.livestream;
    const pbUrl = ch.playback_url ?? ls?.playback_url;
    if (!ls || !pbUrl) {
      return { ok: false, reason: "البث واقف دابا — خد رابط ديال VOD ولا كليب من القناة" };
    }
    return {
      ok: true,
      playbackUrl: pbUrl,
      title: ls.session_title ?? `Kick live — ${src.channel}`,
      thumbnail: ls.thumbnail?.url ?? null,
    };
  }
  if (src.kind === "vod") {
    const vod = ch.recent_vods?.find((v) => v.uuid === src.id);
    if (!vod) return { ok: false, reason: "VOD ماكاينش فالقناة (ولاحقات قديمة)" };
    // VOD playback URLs need the /video/ page — let yt-dlp handle it with headers
    return { ok: true, title: vod.session_title ?? `Kick VOD — ${src.channel}`, thumbnail: vod.thumbnail?.url ?? null };
  }
  const clip = ch.recent_clips?.find((c) => c.id === src.id);
  if (clip?.playback_url) {
    return { ok: true, playbackUrl: clip.playback_url, title: clip.title ?? `Kick clip — ${src.channel}` };
  }
  return { ok: false, reason: "الكليب ماكينش ولا ما زال ما مسجل" };
}

export interface KickProbe {
  ok: boolean;
  title?: string;
  channel?: string;
  thumbnail?: string | null;
  durationSec?: number;
  isLive?: boolean;
  reason?: string;
}

/** Metadata probe: Kick API v2 first, yt-dlp (with browser headers) as fallback. */
export function probeKick(url: string, src?: KickSource | null): Promise<KickProbe> {
  const source = src ?? parseKickUrl(url);
  if (source) {
    return probeKickViaApi(source).then((apiProbe) =>
      apiProbe.ok
        ? apiProbe
        // On double failure show the API's friendly Darija reason, never the
        // raw yt-dlp "Command failed: …" dump.
        : probeKickViaYtDlp(url).then((yd) => (yd.ok ? yd : apiProbe))
    );
  }
  return probeKickViaYtDlp(url);
}

async function probeKickViaApi(source: KickSource): Promise<KickProbe> {
  const api = await fetchKickApi(source.channel);
  const ch = api;
  if (!ch) {
    return {
      ok: false,
      reason: "Kick محجوب من هاد السرفور (Cloudflare). جرب عاود من بعد، ولا استعمل رابط VOD ولا كليب بدل صفحة القناة",
    };
  }

  if (source.kind === "live") {
    const ls = ch.livestream;
    if (!ls) {
      return { ok: false, isLive: false, reason: "البث واقف دابا — خد رابط ديال VOD ولا كليب من القناة" };
    }
    return {
      ok: true,
      isLive: true,
      title: ls.session_title ?? `Kick live — ${source.channel}`,
      channel: ch.user?.username ?? source.channel,
      thumbnail: ls.thumbnail?.url ?? null,
    };
  }
  if (source.kind === "vod") {
    // Kick's new API no longer embeds recent_vods in the channel response —
    // fall back to the dedicated /videos endpoint, then accept unknown VODs
    // with generic metadata so imports never hard-fail on listing changes.
    let vod: { uuid?: string; session_title?: string; thumbnail?: { url?: string }; duration?: number } | undefined =
      Array.isArray(ch.recent_vods) ? ch.recent_vods.find((v) => v.uuid === source.id) : undefined;
    if (!vod) {
      try {
        const { stdout } = await execAsync(
          `curl -s -m 20 -H "User-Agent: ${BROWSER_UA}" "https://kick.com/api/v2/channels/${encodeURIComponent(source.channel)}/videos?sort_by=created_at"`,
          { timeout: 30_000 }
        );
        const list = JSON.parse(stdout) as { session_title?: string; uuid?: string }[];
        if (Array.isArray(list)) vod = list.find((v) => v.uuid === source.id);
      } catch { /* fall through to generic metadata */ }
    }
    if (!vod) {
      // VOD exists (the hunter found it via yt-dlp) — proceed with generic metadata.
      return {
        ok: true,
        title: `Kick VOD — ${source.channel}`,
        channel: source.channel,
        thumbnail: null,
      };
    }
    return {
      ok: true,
      title: vod.session_title ?? `Kick VOD — ${source.channel}`,
      channel: ch.user?.username ?? source.channel,
      thumbnail: (vod as { thumbnail?: { url?: string } }).thumbnail?.url ?? null,
      durationSec: (vod as { duration?: number }).duration,
    };
  }
  // New API response no longer embeds recent_clips — let yt-dlp decide.
  if (!Array.isArray(ch.recent_clips)) {
    return { ok: false, reason: "Kick API ما رجعاتش ليستة ديال الكليبات" };
  }
  const clip = ch.recent_clips.find((c) => c.id === source.id);
  if (!clip) return { ok: false, reason: "الكليب ماكينش ولا ما زال ما مسجل" };
  return {
    ok: true,
    title: clip.title ?? `Kick clip — ${source.channel}`,
    channel: ch.user?.username ?? source.channel,
    thumbnail: null,
  };
}

/** yt-dlp fallback with browser-like headers + optional KICK_COOKIES_FILE. */
function probeKickViaYtDlp(url: string): Promise<KickProbe> {
  return new Promise((resolve) => {
    const args = [
      "-m", "yt_dlp", "--skip-download", "--no-playlist", "--no-warnings",
      "--dump-single-json", ...kickYtDlpBaseArgs(), url,
    ];
    execFile("python3", args, { timeout: 45_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) {
        // Prefer stderr (the actual yt-dlp error) over the full "Command failed: …" dump.
        const errObj = err as { message?: string; stderr?: string | Buffer } | undefined;
        const msg = String(errObj?.stderr ?? "").trim() || String(errObj?.message ?? "");
        if (/not currently live/i.test(msg)) {
          resolve({ ok: false, isLive: false, reason: "البث واقف دابا — خد رابط ديال VOD ولا كليب من القناة" });
          return;
        }
        const blocked = /403|Forbidden|Cloudflare|Unable to download webpage/i.test(msg);
        resolve({
          ok: false,
          reason: blocked
            ? "Kick حاجب IP ديال السرفور (Cloudflare). الحل: حط KICK_COOKIES_FILE فـ Variables (cookies من المتصفح ديالك) ولا ثبت yt-dlp محلياً"
            : msg.slice(0, 300) || "Kick probe failed",
        });
        return;
      }
      try {
        const info = JSON.parse(stdout) as {
          title?: string; uploader?: string; channel?: string; thumbnail?: string;
          duration?: number; is_live?: boolean; live_status?: string;
        };
        resolve({
          ok: true,
          title: info.title,
          channel: info.channel ?? info.uploader,
          thumbnail: info.thumbnail ?? null,
          durationSec: typeof info.duration === "number" ? info.duration : undefined,
          isLive: !!info.is_live,
        });
      } catch {
        resolve({ ok: false, reason: "Could not parse yt-dlp output for Kick" });
      }
    });
  });
}

export interface LiveRecordOptions {
  url: string;
  outDir: string;
  maxMinutes: number; // record at most this many minutes, then stop
  onProgress?: (mbSoFar: number) => void;
  onLog?: (line: string) => void;
}

export interface LiveRecordResult {
  filePath: string; // final remuxed mp4
  recordedSec: number;
}

/**
 * Record a Kick LIVE stream from "now" for up to maxMinutes.
 * - Resolves the raw HLS playback_url via Kick's public API first (fast,
 *   extractor-free). Falls back to the channel page URL via yt-dlp.
 * - yt-dlp grabs the live HLS and writes it to disk — grows on disk, never
 *   fully in RAM.
 * - When the deadline hits (or the stream ends), the recording is remuxed to
 *   a clean mp4 with ffmpeg -c copy (no re-encode).
 * Returns even if the stream died early — a partial recording is fine.
 */
export function recordKickLive(opts: LiveRecordOptions): Promise<LiveRecordResult> {
  return new Promise((resolve, reject) => {
    const src = parseKickUrl(opts.url);
    void (async () => {
      let targetUrl = opts.url;
      if (src?.kind === "live") {
        const pb = await resolveKickPlayback(src);
        if (pb.ok && pb.playbackUrl) {
          opts.onLog?.(`kick-api: got playback URL (${pb.playbackUrl.split("?")[0].slice(0, 80)}…)`);
          targetUrl = pb.playbackUrl;
        } else {
          opts.onLog?.(`kick-api: ${pb.reason ?? "no playback URL"} — falling back to yt-dlp extractor`);
        }
      }
      startRecording(targetUrl);
    })().catch(reject);

    function startRecording(targetUrl: string) {
      const args = [
        "-m", "yt_dlp", "--newline", "--no-warnings",
        ...kickYtDlpBaseArgs(),
        "--hls-use-mpegts", // live-friendly container; remuxed below
        "--no-part",        // avoids ".part" suffix quirks on live HLS
        "--http-chunk-size", "10M", // smaller HLS chunks survive flaky edges
        "-f", "1080p60/720p60/b",
        "-o", path.join(opts.outDir, "live_record.mp4"),
        targetUrl,
      ];
      const child = spawn("python3", args, { stdio: ["ignore", "pipe", "pipe"] });
      let outPath = path.join(opts.outDir, "live_record.mp4");
      let lastProgress = 0;

      const deadline = setTimeout(() => {
        opts.onLog?.("record-deadline-reached");
        child.kill("SIGINT"); // graceful: yt-dlp finalizes the file
        setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* already dead */ } }, 10_000);
      }, opts.maxMinutes * 60_000);

      child.stdout.on("data", (d) => String(d).split("\n").forEach((l) => { const t = l.trim(); if (t) opts.onLog?.(t); }));
      child.stderr.on("data", (d) => String(d).split("\n").forEach((l) => { const t = l.trim(); if (t) opts.onLog?.(t); }));

      // progress ping every 10s (file size based)
      const timer = setInterval(() => {
        try {
          lastProgress = fs.existsSync(outPath) ? fs.statSync(outPath).size / 1024 / 1024 : 0;
        } catch { /* file not created yet */ }
        opts.onProgress?.(lastProgress);
      }, 10_000);

      child.on("close", async (code) => {
        clearTimeout(deadline);
        clearInterval(timer);
        try {
          if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 500_000) {
            return reject(new Error("التسجيل ما بداش — Kick حاجب IP السرفور ولا البث واقف. جرب cookies (KICK_COOKIES_FILE) ولا عاود من بعد"));
          }
          // Remux mpegts → clean mp4 (stream copy, fast)
          const rawFile = outPath;
          const finalFile = path.join(opts.outDir, "live_record_final.mp4");
          await new Promise<void>((res2, rej2) => {
            execFile("ffmpeg", [
              "-hide_banner", "-loglevel", "error", "-y",
              "-i", rawFile, "-c", "copy", "-movflags", "+faststart", finalFile,
            ], { timeout: 10 * 60_000 }, (err) => (err ? rej2(err) : res2()));
          });
          try { fs.unlinkSync(rawFile); } catch { /* ignore */ }
          const recordedSec = Math.round(fs.statSync(finalFile).size / 1024 / 1024 * 10) / 10;
          resolve({ filePath: finalFile, recordedSec });
        } catch (e) {
          reject(e as Error);
        }
      });
      child.on("error", (err) => { clearTimeout(deadline); clearInterval(timer); reject(err); });
    }
  });
}
