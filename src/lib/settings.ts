import { db } from "@/lib/db";

export interface StudioSettings {
  clipMinDuration: number;
  clipMaxDuration: number;
  chunkSeconds: number;
  sceneThreshold: number;
  watermarkText: string;
  outputWidth: number;
  outputHeight: number;
  maxClips: number;
  subtitlesEnabled: boolean;
  quality: "fast" | "balanced" | "high";
  cleanupTmpHours: number;
  glmTextModel: string;
  glmVisionModel: string;
  aiEnabled: boolean;
  // YouTube channel connection
  ytClientId: string;
  ytClientSecret: string;
  ytRefreshToken: string;
  ytAccessToken: string;
  ytPrivacy: "public" | "unlisted" | "private";
  ytAutoPublish: boolean;
  // External storage (Filebase / R2)
  storageUploadEnabled: boolean;     // auto-upload source videos after import/pipeline
  storageDeleteLocalAfterUpload: boolean; // free local disk once upload is verified
  storageRetentionDays: number;      // keep objects for N days (0 = forever)
  storageAccessKey: string;          // Filebase access key (or S3-compatible key)
  storageSecretKey: string;          // Filebase secret key
  storageBucket: string;             // bucket name
  storageEndpoint: string;           // optional endpoint override
  // 🎯 Auto-Hunter (القنّاص) — autonomous hunt → shorts → publish loop
  hunterEnabled: boolean;            // master switch for the background loop
  hunterKeywords: string;            // comma-separated search keywords
  hunterMinViews: number;            // minimum view count to consider a source
  hunterIntervalMin: number;         // minutes between hunt cycles
  hunterDownloadMinutes: number;     // how many minutes of the source to grab
  hunterMaxShorts: number;           // top N shorts approved/published per cycle
  hunterAutoPublish: boolean;        // true: publish at once — false: schedule at golden slots
  hunterAudience: string;            // "arabic" | "international" | "mixed"
  hunterKickChannels: string;        // Kick channel fallback (YouTube blocks cloud IPs)
  // 💗 GTA VI Romance — isolated module with its OWN YouTube channel
  romanceEnabled: boolean;           // master switch for the romance loop
  romanceKickChannels: string;       // Kick channels to hunt for romance moments
  romanceYtClientId: string;         // channel #2 OAuth credentials
  romanceYtClientSecret: string;
  romanceYtRefreshToken: string;
  romanceYtPrivacy: "public" | "unlisted" | "private";
  romanceMaxShorts: number;          // top N romance shorts per analysis
  romanceMinScore: number;           // minimum romance score (0-100) to publish
  romanceAutoPublish: boolean;       // publish at once vs manual approve
}

const DEFAULTS: StudioSettings = {
  clipMinDuration: 8,
  clipMaxDuration: 20,
  chunkSeconds: 600,
  sceneThreshold: 0.28,
  watermarkText: "GTA 6 VIBES",
  outputWidth: 1080,
  outputHeight: 1920,
  maxClips: 6,
  subtitlesEnabled: false,
  quality: "balanced",
  cleanupTmpHours: 24,
  glmTextModel: "glm-4.6",
  glmVisionModel: "glm-4.6v",
  aiEnabled: true,
  ytClientId: "",
  ytClientSecret: "",
  ytRefreshToken: "",
  ytAccessToken: "",
  ytPrivacy: "public",
  ytAutoPublish: false,
  storageUploadEnabled: true,
  storageDeleteLocalAfterUpload: true,
  storageRetentionDays: 30,
  storageAccessKey: "",
  storageSecretKey: "",
  storageBucket: "",
  storageEndpoint: "",
  hunterEnabled: true,
  hunterKeywords: "gta 6 gameplay, gta 6 funny moments, gta 6 stream highlights",
  hunterMinViews: 50000,
  hunterIntervalMin: 120,
  hunterDownloadMinutes: 10,
  hunterMaxShorts: 4,
  hunterAutoPublish: true,
  hunterAudience: "arabic",
  hunterKickChannels: "davyjones,yassplaystv",
  romanceEnabled: false,
  romanceKickChannels: "yassplaystv",
  romanceYtClientId: "",
  romanceYtClientSecret: "",
  romanceYtRefreshToken: "",
  romanceYtPrivacy: "public",
  romanceMaxShorts: 4,
  romanceMinScore: 55,
  romanceAutoPublish: true,
};

export async function getSettings(): Promise<StudioSettings> {
  const rows = await db.setting.findMany();
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const out: StudioSettings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS) as (keyof StudioSettings)[]) {
    if (map[key] === undefined) continue;
    const def = DEFAULTS[key];
    const rec = out as unknown as Record<string, unknown>;
    if (typeof def === "boolean") rec[key] = map[key] === "true";
    else if (typeof def === "number") rec[key] = Number(map[key]) || (def as number);
    else rec[key] = map[key];
  }
  return out;
}

export async function saveSettings(patch: Partial<StudioSettings>): Promise<StudioSettings> {
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULTS) || value === undefined) continue;
    await db.setting.upsert({
      where: { key },
      update: { value: String(value) },
      create: { key, value: String(value) },
    });
  }
  return getSettings();
}
