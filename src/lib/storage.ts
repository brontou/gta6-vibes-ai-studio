/**
 * External object storage — generic S3-compatible layer.
 *
 * Primary provider: Filebase (https://filebase.com) — official S3-compatible
 * endpoint. Cloudflare R2 credentials are accepted as an automatic fallback
 * since both speak the same S3 API; the provider is detected from .env.
 *
 * ── Environment variables (server-side only, never exposed to the client) ──
 *   FILEBASE_ACCESS_KEY   Filebase Access Key    (Account → Access Keys)
 *   FILEBASE_SECRET_KEY   Filebase Secret Key
 *   FILEBASE_BUCKET       Filebase bucket name   (e.g. gta6-vibes)
 *   FILEBASE_ENDPOINT     optional override, default: https://s3.filebase.com
 *
 *   R2 fallback (used only when the FILEBASE_* vars are absent):
 *   R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET / R2_PREFIX
 *
 * Features:
 *  - Multipart uploads via @aws-sdk/lib-storage (8 MiB parts, 4 concurrent)
 *  - Post-upload verification (HeadObject + size match) BEFORE the local copy
 *    is ever deleted
 *  - Streamed downloads into the local processing workspace with progress
 *  - Real listing / head / delete / usage accounting (paginated)
 *  - DB sync: Video.storageKey / storageStatus / storageUploadedAt / storageError
 *  - Interrupted-state recovery: stale "uploading" rows reset after restarts
 *  - Live progress maps (upload/download percent) exposed via /api/storage
 *  - Retention: objects older than settings.storageRetentionDays can be pruned
 */
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  HeadBucketCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { createReadStream, createWriteStream, statSync, unlinkSync, existsSync, mkdirSync } from "fs";
import { Readable } from "stream";
import { pipeline as streamPipeline } from "stream/promises";
import path from "path";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { UPLOADS_DIR } from "@/lib/ffmpeg";

// ── Config ───────────────────────────────────────────────────────────────────

export interface StorageConfig {
  provider: "filebase" | "r2";
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  prefix: string;
}

/**
 * Resolve storage config — priority: settings UI (DB) → .env FILEBASE_* → .env R2_*.
 * Secrets from the DB never leave the server (masked in API responses).
 */
export async function getStorageConfig(): Promise<StorageConfig | null> {
  const s = await getSettings();
  const dbKey = s.storageAccessKey?.trim();
  const dbSecret = s.storageSecretKey?.trim();
  const dbBucket = s.storageBucket?.trim();
  if (dbKey && dbSecret && dbBucket) {
    return {
      provider: "filebase",
      endpoint: s.storageEndpoint?.trim() || process.env.FILEBASE_ENDPOINT?.trim() || "https://s3.filebase.com",
      accessKeyId: dbKey,
      secretAccessKey: dbSecret,
      bucket: dbBucket,
      prefix: (process.env.STORAGE_PREFIX?.trim() || "gta-studio/").replace(/\/?$/, "/"),
    };
  }
  const fbKey = process.env.FILEBASE_ACCESS_KEY?.trim();
  const fbSecret = process.env.FILEBASE_SECRET_KEY?.trim();
  const fbBucket = process.env.FILEBASE_BUCKET?.trim();
  if (fbKey && fbSecret && fbBucket) {
    return {
      provider: "filebase",
      endpoint: process.env.FILEBASE_ENDPOINT?.trim() || "https://s3.filebase.com",
      accessKeyId: fbKey,
      secretAccessKey: fbSecret,
      bucket: fbBucket,
      prefix: (process.env.STORAGE_PREFIX?.trim() || "gta-studio/").replace(/\/?$/, "/"),
    };
  }
  // R2 fallback
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.R2_BUCKET?.trim();
  if (accountId && accessKeyId && secretAccessKey && bucket) {
    return {
      provider: "r2",
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      accessKeyId,
      secretAccessKey,
      bucket,
      prefix: (process.env.R2_PREFIX?.trim() || "gta-studio/").replace(/\/?$/, "/"),
    };
  }
  return null;
}

export async function storageConfigured(): Promise<boolean> {
  return (await getStorageConfig()) !== null;
}

function client(cfg: StorageConfig): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: cfg.endpoint,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    forcePathStyle: cfg.provider === "filebase", // Filebase expects path-style URLs
    maxAttempts: 3, // SDK-level retry with exponential backoff
  });
}

/** Retry helper for transient network failures (uploads/downloads/list). */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseDelayMs = 800): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, i)));
      }
    }
  }
  throw lastErr;
}

function storageKeyFor(videoId: string, filename: string, cfg: StorageConfig): string {
  return `${cfg.prefix}videos/${videoId}/${filename}`;
}

// ── Live progress (in-memory, per process) ───────────────────────────────────

export interface TransferProgress {
  kind: "upload" | "download";
  percent: number;
  mb: number;
  totalMb: number;
  updatedAt: string;
}

const globalForStorage = globalThis as unknown as {
  __storageUploads?: Set<string>;
  __storageProgress?: Map<string, TransferProgress>;
};

function progressMap(): Map<string, TransferProgress> {
  return (globalForStorage.__storageProgress ??= new Map());
}

export function getTransferProgress(videoId: string): TransferProgress | null {
  return progressMap().get(videoId) ?? null;
}

function setProgress(videoId: string, p: Omit<TransferProgress, "updatedAt">): void {
  progressMap().set(videoId, { ...p, updatedAt: new Date().toISOString() });
}

function clearProgress(videoId: string): void {
  progressMap().delete(videoId);
}

// ── Connection test ──────────────────────────────────────────────────────────

export interface StorageTestResult {
  ok: boolean;
  configured: boolean;
  provider: string | null;
  steps: { name: string; ok: boolean; detail: string; ms?: number }[];
}

/** Extract a human-readable message from an S3 SDK error. */
function s3ErrDetail(err: unknown): string {
  const e = err as { message?: string; name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  const code = e.Code || e.name || "UnknownError";
  const status = e.$metadata?.httpStatusCode;
  let hint = "";
  if (/403|AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch/i.test(`${code} ${e.message ?? ""}`))
    hint = " — access key / secret غالطين، ولا المفتاح ما عندوش صلاحية على هاد الـbucket";
  else if (/404|NotFound|NoSuchBucket/i.test(`${code} ${e.message ?? ""}`))
    hint = " — الـbucket ماكاينش تحت هاد الحساب، تحقق من السمية";
  else if (/ENOTFOUND|fetch failed|ECONNREFUSED/i.test(e.message ?? ""))
    hint = " — ماقدرناش نوصلو للـendpoint، تحقق من الشبكة/الـendpoint";
  return `${code}${status ? ` (HTTP ${status})` : ""}: ${e.message ?? ""}${hint}`.trim();
}

/** Connection test + round-trip upload/retrieve/verify/delete of a sample object. */
export async function testStorage(): Promise<StorageTestResult> {
  const cfg = await getStorageConfig();
  const steps: StorageTestResult["steps"] = [];
  if (!cfg) {
    return {
      ok: false,
      configured: false,
      provider: null,
      steps: [{
        name: "config",
        ok: false,
        detail: "Credentials missing — set FILEBASE_ACCESS_KEY, FILEBASE_SECRET_KEY, FILEBASE_BUCKET in .env (or R2_* fallback) and restart",
      }],
    };
  }
  const s3 = client(cfg);
  const mark = (name: string, ok: boolean, detail: string) =>
    steps.push({ name, ok, detail });

  // 1) Bucket reachable?
  const t0 = Date.now();
  try {
    await s3.send(new HeadBucketCommand({ Bucket: cfg.bucket }));
    mark("connection", true, `${cfg.provider}: bucket "${cfg.bucket}" reachable via ${cfg.endpoint}`);
  } catch (err) {
    mark("connection", false, `HeadBucket failed: ${s3ErrDetail(err)}`);
    return { ok: false, configured: true, provider: cfg.provider, steps };
  }
  steps[steps.length - 1].ms = Date.now() - t0;

  // 2) Round-trip: upload sample → retrieve → verify byte-for-byte → delete
  const key = `${cfg.prefix}test/roundtrip-${Date.now()}.txt`;
  const payload = Buffer.from(`GTA 6 Vibes Studio storage round-trip test — ${new Date().toISOString()} — provider: ${cfg.provider}`);
  const testSteps: [string, () => Promise<string>][] = [
    ["upload", async () => {
      await s3.send(new PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: payload, ContentType: "text/plain" }));
      return `Uploaded ${payload.length} bytes → ${key}`;
    }],
    ["retrieve", async () => {
      const res = await s3.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
      const body = await res.Body?.transformToByteArray();
      return body && Buffer.compare(Buffer.from(body), payload) === 0
        ? "Retrieved — content verified byte-for-byte"
        : "Retrieved but content MISMATCH";
    }],
    ["delete", async () => {
      await s3.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: key }));
      return "Test object deleted";
    }],
  ];
  for (const [name, fn] of testSteps) {
    const t = Date.now();
    try {
      const detail = await fn();
      steps.push({ name, ok: !detail.includes("MISMATCH"), detail, ms: Date.now() - t });
    } catch (err) {
      steps.push({ name, ok: false, detail: (err as Error).message, ms: Date.now() - t });
    }
  }
  return { ok: steps.every((s) => s.ok), configured: true, provider: cfg.provider, steps };
}

// ── Upload (multipart + verification) ────────────────────────────────────────

export interface StorageUploadProgress {
  uploadedMb: number;
  totalMb: number;
  percent: number;
}

/**
 * Upload a local file to external storage using multipart parts.
 * Order of operations (safety):
 *  1. multipart upload (lib-storage, 8 MiB parts)
 *  2. HeadObject verification: object exists AND size matches the local file
 *  3. only then mark uploaded / delete the local copy (if requested)
 */
export async function uploadVideoToStorage(
  videoId: string,
  opts: { deleteLocalAfter?: boolean } = {}
): Promise<{ ok: boolean; key?: string; verified?: boolean; error?: string }> {
  const cfg = await getStorageConfig();
  if (!cfg) return { ok: false, error: "External storage not configured" };
  const video = await db.video.findUnique({ where: { id: videoId } });
  if (!video) return { ok: false, error: "Video not found" };
  if (!video.path || !existsSync(video.path)) {
    await db.video.update({ where: { id: videoId }, data: { storageStatus: "failed", storageError: "Local file missing — retrieve from storage or re-import first" } });
    return { ok: false, error: "Local file missing" };
  }
  const key = video.storageKey ?? storageKeyFor(videoId, path.basename(video.filename), cfg);
  const localBytes = statSync(video.path).size;
  const sizeMb = localBytes / 1024 / 1024;

  await db.video.update({ where: { id: videoId }, data: { storageKey: key, storageStatus: "uploading", storageError: null } });
  setProgress(videoId, { kind: "upload", percent: 0, mb: 0, totalMb: Math.round(sizeMb * 10) / 10 });

  try {
    // IMPORTANT: each retry attempt must create a FRESH Upload instance —
    // lib-storage's Upload can only execute .done() once ("already executed").
    const runUpload = () => {
      const upload = new Upload({
        client: client(cfg),
        params: {
          Bucket: cfg.bucket,
          Key: key,
          Body: createReadStream(video.path),
          ContentType: "video/mp4",
        },
        queueSize: 4,
        partSize: 8 * 1024 * 1024, // 8 MiB parts → multipart for anything larger
        leavePartsOnError: false,  // abort + clean up partial parts on failure
      });
      upload.on("httpUploadProgress", (p) => {
        const uploaded = (p.loaded ?? 0) / 1024 / 1024;
        setProgress(videoId, {
          kind: "upload",
          totalMb: Math.round(sizeMb * 10) / 10,
          percent: Math.min(99, Math.round((uploaded / sizeMb) * 100)),
          mb: Math.round(uploaded * 10) / 10,
        });
      });
      return upload.done();
    };
    await withRetry(runUpload, 2, 1500);

    // ── VERIFY before trusting the upload ──────────────────────────────
    const head = await client(cfg).send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: key }));
    const verified = (head.ContentLength ?? -1) === localBytes;
    if (!verified) {
      throw new Error(`Upload verification failed: stored ${head.ContentLength ?? 0} bytes, local ${localBytes} bytes`);
    }

    await db.video.update({
      where: { id: videoId },
      data: { storageKey: key, storageStatus: "uploaded", storageUploadedAt: new Date(), storageError: null },
    });
    setProgress(videoId, { kind: "upload", percent: 100, mb: Math.round(sizeMb * 10) / 10, totalMb: Math.round(sizeMb * 10) / 10 });
    try {
      const { termLog } = await import("@/lib/term");
      termLog("cloud", `☁️ الرفع للسحاب كمل: ${key} (${Math.round(sizeMb)}MB)${verified ? " · توثق ✅" : ""}`, "ok");
    } catch { /* optional */ }
    if (opts.deleteLocalAfter) {
      try { unlinkSync(video.path); } catch { /* already gone */ }
    }
    setTimeout(() => clearProgress(videoId), 30_000); // keep 100% visible briefly
    return { ok: true, key, verified };
  } catch (err) {
    const message = s3ErrDetail(err);
    await db.video.update({ where: { id: videoId }, data: { storageStatus: "failed", storageError: message } });
    clearProgress(videoId);
    return { ok: false, error: message };
  }
}

/** Non-blocking background upload (safe to call from routes). */
export function queueStorageUpload(videoId: string, deleteLocalAfter: boolean): void {
  const inflight = (globalForStorage.__storageUploads ??= new Set());
  if (inflight.has(videoId)) return;
  inflight.add(videoId);
  void (async () => {
    if (!(await storageConfigured())) { inflight.delete(videoId); return; }
    void db.video.update({ where: { id: videoId }, data: { storageStatus: "pending" } }).catch(() => undefined);
    await uploadVideoToStorage(videoId, { deleteLocalAfter })
      .catch((err) => console.error("[storage] upload failed:", err))
      .finally(() => inflight.delete(videoId));
  })();
}

export function storageUploadInFlight(videoId: string): boolean {
  return globalForStorage.__storageUploads?.has(videoId) ?? false;
}

// ── Download (retrieve to local workspace) ───────────────────────────────────

/**
 * Download a stored object into the local uploads workspace (streamed to
 * disk, never full-in-RAM, with live progress). If the local file already
 * exists it is reused — an active job never triggers a duplicate download.
 */
export async function retrieveVideoFromStorage(videoId: string): Promise<{ ok: boolean; path?: string; error?: string; fromCache?: boolean }> {
  const cfg = await getStorageConfig();
  if (!cfg) return { ok: false, error: "External storage not configured" };
  const video = await db.video.findUnique({ where: { id: videoId } });
  if (!video) return { ok: false, error: "Video not found" };
  if (!video.storageKey) return { ok: false, error: "This video was never uploaded to external storage" };

  if (video.path && existsSync(video.path)) return { ok: true, path: video.path, fromCache: true };

  const destPath = path.join(UPLOADS_DIR, video.filename);
  mkdirSync(UPLOADS_DIR, { recursive: true });
  try {
    await withRetry(async () => {
      const res = await client(cfg).send(new GetObjectCommand({ Bucket: cfg.bucket, Key: video.storageKey! }));
      if (!res.Body) throw new Error("Empty response body");
      const total = res.ContentLength ?? 0;
      let received = 0;
      const stream = res.Body as Readable;
      stream.on("data", (chunk: Buffer) => {
        received += chunk.length;
        setProgress(videoId, {
          kind: "download",
          percent: total ? Math.min(99, Math.round((received / total) * 100)) : 0,
          mb: Math.round((received / 1024 / 1024) * 10) / 10,
          totalMb: Math.round((total / 1024 / 1024) * 10) / 10,
        });
      });
      await streamPipeline(stream, createWriteStream(destPath));
    }, 2, 1200);
  } catch (err) {
    try { if (existsSync(destPath)) unlinkSync(destPath); } catch { /* ignore */ }
    clearProgress(videoId);
    return { ok: false, error: (err as Error).message ?? String(err) };
  }
  await db.video.update({ where: { id: videoId }, data: { path: destPath } });
  setProgress(videoId, { kind: "download", percent: 100, mb: 0, totalMb: 0 });
  setTimeout(() => clearProgress(videoId), 30_000);
  return { ok: true, path: destPath };
}

/** Generic object download (dashboard restore for any key). */
export async function downloadObjectToFile(key: string, destPath: string): Promise<void> {
  const cfg = await getStorageConfig();
  if (!cfg) throw new Error("External storage not configured");
  await withRetry(async () => {
    const res = await client(cfg).send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
    if (!res.Body) throw new Error("Empty response body");
    await streamPipeline(res.Body as Readable, createWriteStream(destPath));
  }, 2, 1200);
}

// ── Listing / metadata / delete / usage ──────────────────────────────────────

export interface StorageObjectInfo {
  key: string;
  sizeBytes: number;
  sizeMb: number;
  lastModified: string;
  isVideo: boolean;
}

export async function listStorageObjects(): Promise<{ ok: boolean; objects: StorageObjectInfo[]; error?: string; totalMb: number }> {
  const cfg = await getStorageConfig();
  if (!cfg) return { ok: false, objects: [], error: "External storage not configured", totalMb: 0 };
  const s3 = client(cfg);
  const objects: StorageObjectInfo[] = [];
  try {
    let token: string | undefined;
    do {
      const res = await s3.send(new ListObjectsV2Command({ Bucket: cfg.bucket, Prefix: cfg.prefix, ContinuationToken: token, MaxKeys: 1000 }));
      for (const o of res.Contents ?? []) {
        if (!o.Key) continue;
        objects.push({
          key: o.Key,
          sizeBytes: o.Size ?? 0,
          sizeMb: Math.round(((o.Size ?? 0) / 1024 / 1024) * 10) / 10,
          lastModified: (o.LastModified ?? new Date()).toISOString(),
          isVideo: /\.(mp4|mkv|ts|webm)$/i.test(o.Key),
        });
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
    return { ok: true, objects, totalMb: Math.round((objects.reduce((a, o) => a + o.sizeBytes, 0) / 1024 / 1024) * 10) / 10 };
  } catch (err) {
    return { ok: false, objects, error: (err as Error).message, totalMb: 0 };
  }
}

export async function headStorageObject(key: string): Promise<{ ok: boolean; sizeBytes?: number; lastModified?: string; error?: string }> {
  const cfg = await getStorageConfig();
  if (!cfg) return { ok: false, error: "External storage not configured" };
  try {
    const res = await client(cfg).send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: key }));
    return { ok: true, sizeBytes: res.ContentLength ?? 0, lastModified: (res.LastModified ?? new Date()).toISOString() };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function deleteStorageObject(key: string): Promise<{ ok: boolean; error?: string }> {
  const cfg = await getStorageConfig();
  if (!cfg) return { ok: false, error: "External storage not configured" };
  try {
    await client(cfg).send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: key }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

// ── Local resolution for the AI pipeline ─────────────────────────────────────

/**
 * Ensure the source video exists locally before FFmpeg processing:
 *  - local file present   → use it (no duplicate download during an active job)
 *  - local missing + storageKey → stream it down into uploads/ and patch DB
 */
export async function ensureLocalVideo(videoId: string): Promise<string> {
  const video = await db.video.findUnique({ where: { id: videoId } });
  if (!video) throw new Error("Video not found");
  if (video.path && existsSync(video.path)) return video.path;
  if (video.storageKey) {
    const res = await retrieveVideoFromStorage(videoId);
    if (!res.ok || !res.path) throw new Error(`Source video is not on local disk and storage retrieval failed: ${res.error}`);
    return res.path;
  }
  throw new Error("Source video file is missing locally and was never uploaded to external storage");
}

// ── Maintenance ──────────────────────────────────────────────────────────────

/**
 * Reset rows stuck in "uploading"/"downloading" (e.g. app restarted mid-transfer)
 * to "failed" so they show up in the dashboard with a retry button.
 */
export async function resetStaleTransfers(): Promise<number> {
  // Any "uploading" row that is NOT in this process's in-flight set is stale
  // (the app restarted mid-transfer, killing the multipart context).
  const stale = await db.video.findMany({ where: { storageStatus: "uploading" } });
  const toReset = stale.filter((v) => !storageUploadInFlight(v.id));
  if (toReset.length) {
    await db.video.updateMany({
      where: { id: { in: toReset.map((v) => v.id) } },
      data: { storageStatus: "failed", storageError: "Transfer interrupted (app restart or crash) — retry from the Storage dashboard" },
    });
  }
  return toReset.length;
}

/**
 * Retention policy: delete stored objects older than settings.storageRetentionDays
 * (0 = keep forever). Deletes the object AND clears the DB fields.
 */
export async function applyRetention(): Promise<{ deleted: string[]; kept: number }> {
  const settings = await getSettings();
  if (settings.storageRetentionDays <= 0) return { deleted: [], kept: 0 };
  const cutoffMs = settings.storageRetentionDays * 86_400_000;
  const listing = await listStorageObjects();
  if (!listing.ok) return { deleted: [], kept: 0 };
  const deleted: string[] = [];
  for (const obj of listing.objects) {
    if (obj.key.includes("/test/")) continue;
    if (Date.now() - new Date(obj.lastModified).getTime() < cutoffMs) continue;
    const del = await deleteStorageObject(obj.key);
    if (del.ok) {
      deleted.push(obj.key);
      const video = await db.video.findFirst({ where: { storageKey: obj.key } });
      if (video) {
        await db.video.update({ where: { id: video.id }, data: { storageKey: null, storageStatus: "none", storageUploadedAt: null, storageError: "Object expired per retention policy" } });
      }
    }
  }
  return { deleted, kept: listing.objects.length - deleted.length };
}
