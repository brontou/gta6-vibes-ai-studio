import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

/* ── TWITCH SOURCE SUPPORT ──────────────────────────────────────────────
 * Twitch VODs download fine from this server IP (unlike YouTube, which
 * bot-checks datacenter IPs). GTA RP content lives mostly on Twitch +
 * Kick, so the romance hunter scans both.
 *
 * URL forms accepted:
 *   https://www.twitch.tv/videos/2624945988
 *   https://www.twitch.tv/ratedepicz/videos/2624945988
 *   https://www.twitch.tv/videos/v2624945988   (yt-dlp listing id form)
 * ────────────────────────────────────────────────────────────────────── */

export interface TwitchVod {
  id: string;
  url: string;
  title: string;
  durationSec: number;
}

const NUM_ID_RE = /^\d{6,}$/;

export function parseTwitchUrl(rawUrl: string): { id: string; normalizedUrl: string } | null {
  try {
    const u = new URL(rawUrl);
    if (!/^(www\.)?twitch\.tv$/i.test(u.hostname)) return null;
    const parts = u.pathname.split("/").filter(Boolean);
    // /videos/<id>  or  /<channel>/videos/<id>
    const idx = parts.findIndex((p) => p.toLowerCase() === "videos");
    if (idx === -1 || idx + 1 >= parts.length) return null;
    const id = parts[idx + 1].replace(/^v/i, "");
    if (!NUM_ID_RE.test(id)) return null;
    return { id, normalizedUrl: `https://www.twitch.tv/videos/${id}` };
  } catch {
    return null;
  }
}

/** List recent VODs of a Twitch channel (flat, no per-VOD extraction). */
export async function twitchChannelVods(channel: string): Promise<TwitchVod[]> {
  const { stdout } = await execAsync(
    `python3 -m yt_dlp --impersonate chrome --flat-playlist --no-warnings --print "%(id)s|%(duration)s|%(title)s" "https://www.twitch.tv/${channel}/videos"`,
    { timeout: 120_000 }
  );
  return stdout
    .split(/\n|\\n/) // yt-dlp may print real or literal newlines
    .filter(Boolean)
    .map((line) => {
      const [id, dur, ...t] = line.split(/\||\\\|/); // real pipe or literal \|
      return {
        id: (id ?? "").trim().replace(/^v/i, ""),
        url: `https://www.twitch.tv/videos/${(id ?? "").trim().replace(/^v/i, "")}`,
        title: (t.join(" ") || "").slice(0, 180),
        durationSec: Number(dur) || 0,
      };
    })
    .filter((v) => NUM_ID_RE.test(v.id) && v.durationSec > 60); // skip junk/shorts
}
