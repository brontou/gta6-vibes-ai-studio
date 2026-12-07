import { NextResponse } from "next/server";
import {
  parseYouTubeUrl, fetchOEmbed, probeWithYtDlp,
} from "@/lib/youtube";
import { parseKickUrl, probeKick } from "@/lib/kick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Analyze a YouTube OR Kick URL: validate it, fetch public metadata
 * (YouTube: official oEmbed; Kick: yt-dlp metadata probe), and probe
 * availability with yt-dlp. Never downloads media.
 */
export async function POST(request: Request) {
  const { url } = (await request.json().catch(() => ({}))) as { url?: string };
  if (!url) return NextResponse.json({ error: "No URL provided" }, { status: 400 });

  /* ── Kick ──────────────────────────────────────────────────────────── */
  const kick = parseKickUrl(url);
  if (kick) {
    const probe = await probeKick(kick.normalizedUrl, kick);
    if (!probe.ok) {
      return NextResponse.json({ error: probe.reason ?? "Kick lookup failed" }, { status: 404 });
    }
    const isLive = kick.kind === "live" && probe.isLive;
    const offlineChannel = kick.kind === "live" && !probe.isLive && !probe.durationSec;
    return NextResponse.json({
      video: {
        videoId: `kick_${kick.id}`,
        url: kick.normalizedUrl,
        kind: kick.kind,
        source: "kick",
        title: probe.title ?? `Kick ${kick.kind}`,
        channel: probe.channel ?? kick.channel,
        channelUrl: `https://kick.com/${kick.channel}`,
        thumbnail: probe.thumbnail ?? null,
        durationSec: probe.durationSec ?? null,
        availability: isLive ? "live" : "public",
        liveStatus: probe.isLive ? "is_live" : "post_live",
        license: null,
        wasLive: kick.kind === "vod",
        downloadable: isLive ? true : kick.kind !== "live" || !!probe.durationSec,
        blockedReason: offlineChannel
          ? "القناة واقفة دابا (ماشي حي) — إلا كاين VOD ولا كليب خد الرابط ديالو ديركت"
          : isLive
            ? "بث مباشر حي! غادي نسجل منه من دابا للمدة لي تختار"
            : null,
        needsCookies: !!(process.env.KICK_COOKIES_FILE ?? null), // Kick gates cloud IPs behind Cloudflare
      },
    });
  }

  /* ── YouTube ───────────────────────────────────────────────────────── */
  const parsed = parseYouTubeUrl(url);
  if (!parsed) {
    return NextResponse.json(
      { error: "ماشي رابط صحيح. المدعوم: YouTube (watch/youtu.be/live/shorts) ولا Kick (VOD /videos/… و clip /clips/…)" },
      { status: 400 }
    );
  }

  const meta = await fetchOEmbed(parsed.videoId);
  if (!meta) {
    return NextResponse.json(
      { error: "Video not found or not publicly listed (official oEmbed lookup failed). Check the URL or the video's visibility." },
      { status: 404 }
    );
  }

  const probe = await probeWithYtDlp(parsed.normalizedUrl, process.env.YOUTUBE_COOKIES_FILE ?? null);

  return NextResponse.json({
    video: {
      videoId: parsed.videoId,
      url: parsed.normalizedUrl,
      kind: parsed.kind,
      source: "youtube",
      title: meta.title,
      channel: meta.channel,
      channelUrl: meta.channelUrl,
      thumbnail: meta.thumbnail,
      durationSec: probe.duration ?? null,
      availability: probe.availability ?? "unknown",
      liveStatus: probe.liveStatus ?? null,
      license: probe.license ?? null,
      wasLive: probe.wasLive ?? null,
      downloadable: probe.available,
      blockedReason: probe.reason ?? null,
      // true when we simply cannot verify availability from this server IP
      needsCookies: probe.extractionUnavailable ?? false,
    },
  });
}
