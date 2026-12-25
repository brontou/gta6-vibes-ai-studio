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
  romanceTwitchChannels: string;     // Twitch channels to hunt (Twitch works from this IP, YouTube doesn't)
  romanceYtClientId: string;         // channel #2 OAuth credentials
  romanceYtClientSecret: string;
  romanceYtRefreshToken: string;
  romanceYtPrivacy: "public" | "unlisted" | "private";
  romanceQueries: string; // JSON string array — YouTube search queries (love keywords)
  // ── GTA VI TIPS (channel #3, isolated) ──
  tipsEnabled: boolean;
  tipsQueries: string; // JSON string array of YouTube search queries
  tipsMaxShorts: number;
  tipsMinScore: number;
  tipsAutoPublish: boolean;
  tipsYtClientId: string;
  tipsYtClientSecret: string;
  tipsYtRefreshToken: string;
  tipsYtPrivacy: "public" | "unlisted" | "private";
  tipsKickChannels: string; // comma-separated Kick channels playing GTA VI
  romanceMaxShorts: number;          // top N romance shorts per analysis
  romanceMinScore: number;           // minimum romance score (0-100) to publish
  romanceAutoPublish: boolean;       // publish at once vs manual approve
  // ── GTA 6 WILD (channel #4, isolated — crazy/epic/funny moments) ──
  wildEnabled: boolean;
  wildQueries: string; // JSON string array of YouTube search queries
  wildMaxShorts: number;
  wildMinScore: number;
  wildAutoPublish: boolean;
  wildYtClientId: string;
  wildYtClientSecret: string;
  wildYtRefreshToken: string;
  wildYtPrivacy: "public" | "unlisted" | "private";
  wildTopic: string; // "any" = universal viral content (default) | "gta" = GTA only
  wildKickChannels: string; // comma-separated Kick channels streaming GTA 6
  wildTwitchChannels: string; // comma-separated Twitch channels streaming GTA 6
  // ── 🌐 Brows — real-browser content hunt (browser-use) ──
  browsQuery: string;               // default search query for the browser hunt
  browsDashboard: boolean;          // show the Brows card on the dashboard
  // ── 🎬 Clips Kitty upgrades — captions + vertical framing ──
  captionsEnabled: boolean;         // word-synced captions via faster-whisper (CPU)
  verticalFraming: "crop" | "blur"; // crop = zoom-crop center · blur = fit_blur whole frame
  // ── 📦 Telegram Cloud Storage (TCSE) — optional, ON-DEMAND only ──
  tgStorageEnabled: boolean;        // false by default: app behaves exactly as before
  tgStorageBotToken: string;        // storage bot (chunk uploads/downloads), seeded from TELEGRAM_BOT_TOKEN
  tgControlBotToken: string;        // control bot (menus + AI commands), seeded from TELEGRAM_CONTROL_BOT_TOKEN
  tgChatId: string;                 // private chat/channel that stores the chunks (auto-paired)
  tgAdminChatId: string;            // admin chat allowed to send bot commands (auto-paired via /start)
  tgChunkSizeMb: number;            // default 19 — must stay ≤19 for standard Bot API downloads
  tgDeleteLocalAfterUpload: boolean;// free disk once every chunk is verified
  tgRetentionDays: number;          // remote chunk expiry (0 = keep forever)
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
  romanceTwitchChannels: "ratedepicz,Lysium,Timmac",
  romanceYtClientId: "",
  romanceYtClientSecret: "",
  romanceYtRefreshToken: "",
  romanceYtPrivacy: "public",
  romanceQueries: JSON.stringify([
    "GTA 6 love scene",
    "GTA 6 romantic moments",
    "GTA 6 love story cutscene",
    "GTA VI romance Lucia Jason",
    "GTA 6 kiss scene",
  ]),
  tipsEnabled: false,
  tipsQueries: JSON.stringify([
    "GTA 6 vs GTA 5 differences",
    "GTA VI vs GTA V comparison",
    "GTA 6 glitches funny",
    "GTA 6 bug compilation",
    "GTA 6 mission walkthrough how to",
    "GTA 6 tips and tricks",
    "GTA 6 secret locations",
  ]),
  tipsMaxShorts: 4,
  tipsMinScore: 70,
  tipsAutoPublish: true,
  tipsYtClientId: "",
  tipsYtClientSecret: "",
  tipsYtRefreshToken: "",
  tipsYtPrivacy: "public",
  tipsKickChannels: "dtanmanb,picnickbasket,yassplaystv",
  romanceMaxShorts: 4,
  romanceMinScore: 55,
  romanceAutoPublish: true,
  wildEnabled: false,
  // Universal entertaining queries (owner: content need NOT be GTA —
  // broad-appeal, useful or funny, built to reach 1k views fast).
  wildQueries: JSON.stringify([
    "funny moments fails stream",
    "insane clutch gameplay highlight",
    "best stream fails 2026",
    "epic win luckiest moments",
    "funny rage moments gaming",
    "speedrun world record attempt",
    "funny sports fails moments",
  ]),
  wildMaxShorts: 4,
  wildMinScore: 70,
  wildAutoPublish: true,
  wildYtClientId: "",
  wildYtClientSecret: "",
  wildYtRefreshToken: "",
  wildYtPrivacy: "public",
  wildTopic: "any",
  wildKickChannels: "HoneyMad,adinross,xqc",
  wildTwitchChannels: "kaicenat,shroud",
  browsQuery: "gta 6",
  browsDashboard: true,
  captionsEnabled: true,
  verticalFraming: "blur",
  tgStorageEnabled: process.env.TELEGRAM_STORAGE_ENABLED === "true",
  tgStorageBotToken: process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "",
  tgControlBotToken: process.env.TELEGRAM_CONTROL_BOT_TOKEN?.trim() ?? "",
  tgChatId: process.env.TELEGRAM_CHAT_ID?.trim() ?? "",
  tgAdminChatId: "",
  tgChunkSizeMb: Math.min(Number(process.env.TELEGRAM_CHUNK_SIZE_MB) || 19, 19),
  tgDeleteLocalAfterUpload: true,
  tgRetentionDays: 0,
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
