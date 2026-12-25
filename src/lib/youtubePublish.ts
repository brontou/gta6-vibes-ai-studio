import fs from "fs";
import { Readable } from "stream";
import type { StudioSettings } from "@/lib/settings";
import { probeVideo } from "@/lib/ffmpeg";

/**
 * YouTube Data API v3 publishing — Shorts upload for approved clips.
 * Requires the user to create OAuth credentials in Google Cloud Console
 * (client id + client secret + refresh token with youtube.upload scope).
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CHANNEL_URL = "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true";
const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";

export function ytConnected(s: StudioSettings): boolean {
  return Boolean((s.ytRefreshToken || s.ytAccessToken) && (s.ytAccessToken || (s.ytClientId && s.ytClientSecret)));
}

export async function ytAccessToken(s: StudioSettings): Promise<string> {
  if (s.ytAccessToken && !s.ytRefreshToken) return s.ytAccessToken;
  if (!s.ytRefreshToken || !s.ytClientId || !s.ytClientSecret) {
    throw new Error("YouTube credentials are incomplete — set client id, client secret and refresh token in Settings");
  }
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: s.ytClientId,
      client_secret: s.ytClientSecret,
      refresh_token: s.ytRefreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = (await res.json()) as { access_token?: string; error_description?: string; error?: string };
  if (!res.ok || !data.access_token) {
    throw new Error(`YouTube token refresh failed: ${data.error_description ?? data.error ?? res.status}`);
  }
  return data.access_token;
}

export async function ytChannel(s: StudioSettings): Promise<{ id: string; title: string; thumb: string }> {
  const token = await ytAccessToken(s);
  const res = await fetch(CHANNEL_URL, { headers: { Authorization: `Bearer ${token}` } });
  const data = (await res.json()) as {
    error?: { message: string };
    items?: Array<{ id: string; snippet: { title: string; thumbnails?: { default?: { url: string } } } }>;
  };
  if (res.ok && data.items?.[0]) {
    const item = data.items[0];
    return { id: item.id, title: item.snippet.title, thumb: item.snippet.thumbnails?.default?.url ?? "" };
  }
  // youtube.upload scope alone cannot read the channel — fall back to a
  // tokeninfo check (no extra scopes needed) so the connection test still works.
  const info = await fetch(`https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${encodeURIComponent(token)}`);
  const tData = (await info.json()) as { error_description?: string; email?: string; scope?: string; expires_in?: number };
  if (!info.ok) throw new Error(`Token check failed: ${tData.error_description ?? info.status}`);
  return { id: "", title: tData.email ?? "قناتك مربوطة ✅", thumb: "" };
}

export interface ShortUpload {
  filePath: string;
  title: string;
  description: string;
  tags: string[];
  privacy: StudioSettings["ytPrivacy"];
}

/* ── Channel-agnostic OAuth helpers (used by the GTA VI Romance module) ── */

export interface YtCreds {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export function credsConnected(c: YtCreds): boolean {
  return Boolean(c.refreshToken && c.clientId && c.clientSecret);
}

export async function credsAccessToken(c: YtCreds): Promise<string> {
  if (!c.refreshToken || !c.clientId || !c.clientSecret) {
    throw new Error("YouTube credentials are incomplete — set client id, client secret and refresh token");
  }
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: c.clientId,
      client_secret: c.clientSecret,
      refresh_token: c.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = (await res.json()) as { access_token?: string; error_description?: string; error?: string };
  if (!res.ok || !data.access_token) {
    throw new Error(`YouTube token refresh failed: ${data.error_description ?? data.error ?? res.status}`);
  }
  return data.access_token;
}

export async function credsChannel(c: YtCreds): Promise<{ id: string; title: string; thumb: string }> {
  const token = await credsAccessToken(c);
  const res = await fetch(CHANNEL_URL, { headers: { Authorization: `Bearer ${token}` } });
  const data = (await res.json()) as {
    error?: { message: string };
    items?: Array<{ id: string; snippet: { title: string; thumbnails?: { default?: { url: string } } } }>;
  };
  if (res.ok && data.items?.[0]) {
    const item = data.items[0];
    return { id: item.id, title: item.snippet.title, thumb: item.snippet.thumbnails?.default?.url ?? "" };
  }
  const info = await fetch(`https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${encodeURIComponent(token)}`);
  const tData = (await info.json()) as { error_description?: string; email?: string };
  if (!info.ok) throw new Error(`Token check failed: ${tData.error_description ?? info.status}`);
  return { id: "", title: tData.email ?? "القناة مربوطة ✅", thumb: "" };
}

export async function publishShortCreds(c: YtCreds, up: ShortUpload): Promise<{ youtubeId: string }> {
  const token = await credsAccessToken(c);
  return uploadWithToken(token, up);
}

/** Update metadata (title) of an already-published video (main channel creds).
 *  snippet.categoryId is REQUIRED — omitting it resets the category. */
export async function updateVideoTitle(s: StudioSettings, videoId: string, title: string): Promise<void> {
  const token = await ytAccessToken(s);
  const res = await fetch(
    "https://www.googleapis.com/youtube/v3/videos?part=snippet",
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: videoId,
        snippet: { title: title.slice(0, 100), categoryId: "20" }, // 20 = Gaming
      }),
    }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(`YouTube title update failed (${res.status}): ${err.error?.message ?? res.statusText}`);
  }
}

/** Shared resumable upload used by both channels (main + Romance). */
async function uploadWithToken(token: string, up: ShortUpload): Promise<{ youtubeId: string }> {
  const size = fs.statSync(up.filePath).size;
  const meta = {
    snippet: {
      title: up.title.slice(0, 100),
      description: up.description.slice(0, 5000),
      tags: up.tags.slice(0, 30),
      categoryId: "20", // Gaming
    },
    status: {
      privacyStatus: up.privacy,
      selfDeclaredMadeForKids: false,
    },
  };

  // 1) initiate resumable session
  const init = await fetch(UPLOAD_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(size),
      "X-Upload-Content-Type": "video/mp4",
    },
    body: JSON.stringify(meta),
  });
  if (!init.ok) {
    const errText = await init.text();
    throw new Error(`YouTube upload init failed (${init.status}): ${errText.slice(0, 300)}`);
  }
  const location = init.headers.get("location");
  if (!location) throw new Error("YouTube upload session returned no Location header");

  // 2) PUT the video bytes
  const nodeStream = Readable.toWeb(fs.createReadStream(up.filePath)) as unknown as ReadableStream;
  const put = await fetch(location, {
    method: "PUT",
    headers: { "Content-Length": String(size), "Content-Type": "video/mp4" },
    body: nodeStream,
    // @ts-expect-error duplex required for streaming body in Node fetch
    duplex: "half",
  });
  const data = (await put.json()) as { id?: string; error?: { message: string } };
  if (!put.ok || !data.id) {
    throw new Error(`YouTube upload failed (${put.status}): ${data.error?.message ?? "no video id"}`);
  }
  try {
    const { termLog } = await import("@/lib/term");
    termLog("publish", `✅ تنشر فـ يوتوب: https://youtu.be/${data.id} · "${up.title.slice(0, 60)}"`, "ok");
  } catch { /* terminal feed optional */ }
  return { youtubeId: data.id };
}

export async function publishShort(s: StudioSettings, up: ShortUpload): Promise<{ youtubeId: string }> {
  // ── Shorts safety guard (applies to manual, auto and scheduled publish) ──
  // YouTube auto-classifies Shorts by geometry: the file MUST be vertical
  // (portrait) and no longer than 3 minutes. Uploading a horizontal or too-long
  // file would silently publish it as a regular video.
  const probe = await probeVideo(up.filePath);
  if (probe.width > probe.height) {
    throw new Error(
      `Not Shorts-safe: clip is horizontal (${probe.width}x${probe.height}). ` +
      `Vertical 9:16 required — fix the output resolution in Settings (1080x1920) and re-cut.`
    );
  }
  if (probe.durationSec > 180) {
    throw new Error(`Not Shorts-safe: clip is ${probe.durationSec.toFixed(0)}s (max 180s for Shorts).`);
  }
  const token = await ytAccessToken(s);
  return uploadWithToken(token, up);
}
