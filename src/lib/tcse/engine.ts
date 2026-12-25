/**
 * 📦 TCSE — Telegram Cloud Storage Engine (GTA Edit Studio).
 *
 * OPTIONAL module: it only ever runs when the user flips the
 * "Telegram Cloud Storage" toggle in the dashboard (persisted in settings).
 * When disabled every function below is a no-op / passthrough and the
 * existing workflow is byte-for-byte unchanged.
 *
 * Design (per spec):
 *  - original file is split into ≤19MB binary chunks (read as byte ranges —
 *    the whole video NEVER sits in RAM)
 *  - each chunk uploads separately to the private storage chat via the
 *    storage bot (sendDocument, multipart)
 *  - metadata persisted in SQLite (Prisma): file_id, chunk index, totals,
 *    filename, sizes, SHA-256 (file-level + per-chunk)
 *  - local chunks are never written to disk (nothing to clean), the local
 *    ORIGINAL is deleted only after every chunk is verified remotely
 *  - restore re-downloads chunks in order, verifies each chunk's SHA-256,
 *    streams them to disk, then verifies the final size + SHA-256 before
 *    the file is considered identical — never publishes anything else
 *  - retry with exponential backoff, duplicate-upload prevention, unique
 *    clip refs, transaction-safe DB writes, interrupted-op recovery
 *  - restored copies are deleted after a successful YouTube upload
 */
import fs from "fs";
import fsp from "fs/promises";
import crypto from "crypto";
import path from "path";
import os from "os";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { TMP_DIR } from "@/lib/ffmpeg";
import {
  tgCall, tgSendDocument, tgGetFile, tgDownloadFile, tgDeleteMessage, tgGetMe,
} from "./telegram";

// ── clip resolver: one engine, every clip table ──────────────────────────────

export type TcseKind = "main" | "wild" | "romance" | "tips";

export interface ResolvedClip {
  id: string;
  kind: TcseKind;
  path: string;
  videoId: string;
  title: string;
}

async function resolveClip(kind: TcseKind, clipId: string): Promise<ResolvedClip | null> {
  if (kind === "main") {
    const c = await db.clip.findUnique({ where: { id: clipId } });
    return c ? { id: c.id, kind, path: c.path, videoId: c.videoId, title: c.title } : null;
  }
  if (kind === "wild") {
    const c = await db.wildClip.findUnique({ where: { id: clipId } });
    return c ? { id: c.id, kind, path: c.path, videoId: c.videoId, title: c.title } : null;
  }
  if (kind === "romance") {
    const c = await db.romanceClip.findUnique({ where: { id: clipId } });
    return c ? { id: c.id, kind, path: c.path, videoId: c.videoId, title: c.title } : null;
  }
  const c = await db.tipsClip.findUnique({ where: { id: clipId } });
  return c ? { id: c.id, kind, path: c.path, videoId: c.videoId, title: c.title } : null;
}

/** Update the path column on the owning table (used after a restore). */
async function setClipPath(kind: TcseKind, clipId: string, newPath: string): Promise<void> {
  if (kind === "main") await db.clip.update({ where: { id: clipId }, data: { path: newPath } }).catch(() => undefined);
  else if (kind === "wild") await db.wildClip.update({ where: { id: clipId }, data: { path: newPath } }).catch(() => undefined);
  else if (kind === "romance") await db.romanceClip.update({ where: { id: clipId }, data: { path: newPath } }).catch(() => undefined);
  else await db.tipsClip.update({ where: { id: clipId }, data: { path: newPath } }).catch(() => undefined);
}

export function tcseRef(kind: TcseKind, clipId: string): string {
  return `${kind}:${clipId}`;
}

// ── config ───────────────────────────────────────────────────────────────────

export interface TcseConfig {
  enabled: boolean;
  token: string;
  chatId: string;
  chunkSizeBytes: number;
  deleteLocalAfterUpload: boolean;
  retentionDays: number;
}

export async function tcseConfig(): Promise<TcseConfig> {
  const s = await getSettings();
  return {
    enabled: s.tgStorageEnabled,
    token: s.tgStorageBotToken?.trim() ?? "",
    chatId: s.tgChatId?.trim() ?? "",
    chunkSizeBytes: Math.max(1, Math.min(s.tgChunkSizeMb || 19, 50)) * 1024 * 1024,
    deleteLocalAfterUpload: s.tgDeleteLocalAfterUpload,
    retentionDays: s.tgRetentionDays,
  };
}

export function tcseConfigured(cfg: TcseConfig): boolean {
  return Boolean(cfg.token && cfg.chatId);
}

// ── logging + live progress ──────────────────────────────────────────────────

export async function tcseLog(clipRef: string, level: "info" | "ok" | "warn" | "err", message: string): Promise<void> {
  await db.telegramLog.create({ data: { clipRef, level, message: message.slice(0, 500) } }).catch(() => undefined);
  try {
    const { termLog } = await import("@/lib/term");
    termLog("tg-storage", `📦 ${message}`, level === "err" ? "err" : level === "ok" ? "ok" : level === "warn" ? "warn" : "info");
  } catch { /* term optional */ }
}

export interface TcseProgress {
  kind: "upload" | "restore";
  percent: number;
  chunksDone: number;
  chunksTotal: number;
  updatedAt: string;
}

const globalForTcse = globalThis as unknown as {
  __tcseInflight?: Set<string>;
  __tcseProgress?: Map<string, TcseProgress>;
};

function inflight(): Set<string> {
  return (globalForTcse.__tcseInflight ??= new Set());
}

export function tcseInFlight(kind: TcseKind, clipId: string): boolean {
  return inflight().has(tcseRef(kind, clipId));
}

function progressMap(): Map<string, TcseProgress> {
  return (globalForTcse.__tcseProgress ??= new Map());
}

function setProgress(ref: string, p: Omit<TcseProgress, "updatedAt">): void {
  progressMap().set(ref, { ...p, updatedAt: new Date().toISOString() });
}

function clearProgress(ref: string): void {
  setTimeout(() => progressMap().delete(ref), 20_000).unref?.();
}

export function getTcseProgress(kind: TcseKind, clipId: string): TcseProgress | null {
  return progressMap().get(tcseRef(kind, clipId)) ?? null;
}

// ── hashing (streamed — flat memory) ─────────────────────────────────────────

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

function sha256Buf(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

// ── connection check (cached 60s) ────────────────────────────────────────────

interface ConnCache {
  at: number;
  ok: boolean;
  username?: string;
  error?: string;
}
const globalForConn = globalThis as unknown as { __tcseConnCache?: ConnCache };

export async function tcseConnection(force = false): Promise<ConnCache> {
  const cached = globalForConn.__tcseConnCache;
  if (!force && cached && Date.now() - cached.at < 60_000) return cached;
  const cfg = await tcseConfig();
  if (!cfg.token) {
    return (globalForConn.__tcseConnCache = { at: Date.now(), ok: false, error: "TELEGRAM_BOT_TOKEN ناقص" });
  }
  try {
    const me = await tgGetMe(cfg.token);
    return (globalForConn.__tcseConnCache = { at: Date.now(), ok: true, username: me.username });
  } catch (err) {
    return (globalForConn.__tcseConnCache = { at: Date.now(), ok: false, error: (err as Error).message });
  }
}

// ── UPLOAD: split → sendDocument per chunk → verify → free disk ─────────────

export interface TcseUploadResult {
  ok: boolean;
  skipped?: "disabled" | "in-flight" | "already-stored" | "missing-file";
  chunks?: number;
  bytes?: number;
  error?: string;
}

/**
 * Split + upload a clip to Telegram storage.
 * Safe to call repeatedly: already-uploaded chunks are kept (resume),
 * fully-stored clips are skipped (duplicate prevention).
 */
export async function uploadClipToTelegram(
  kind: TcseKind,
  clipId: string,
  opts: { deleteLocalAfter?: boolean } = {}
): Promise<TcseUploadResult> {
  const cfg = await tcseConfig();
  const ref = tcseRef(kind, clipId);

  // ── ON-DEMAND: hard no-op when the user has not enabled the feature ──
  if (!cfg.enabled) return { ok: false, skipped: "disabled" };
  if (!tcseConfigured(cfg)) return { ok: false, error: "تيليجرام ماشي مربوط — حط التوكن و chat_id (زر «رصد المحادثة»)" };
  if (inflight().has(ref)) return { ok: false, skipped: "in-flight" };

  const clip = await resolveClip(kind, clipId);
  if (!clip) return { ok: false, error: `كليب ${ref} غير موجود` };

  let row = await db.telegramClip.findUnique({ where: { clipKind_clipId: { clipKind: kind, clipId } } });
  if (row && row.status === "stored") return { ok: true, skipped: "already-stored", chunks: row.totalChunks, bytes: row.sizeBytes };
  if (!clip.path || !fs.existsSync(clip.path)) {
    if (row) {
      await db.telegramClip.update({ where: { id: row.id }, data: { status: "failed", error: "الملف المحلي مفقود قبل الرفع" } }).catch(() => undefined);
    }
    return { ok: false, skipped: "missing-file", error: "الملف المحلي غير موجود" };
  }

  inflight().add(ref);
  setProgress(ref, { kind: "upload", percent: 0, chunksDone: 0, chunksTotal: 0 });
  const filePath = clip.path;
  try {
    const stat = await fsp.stat(filePath);
    const sizeBytes = stat.size;
    const filename = path.basename(filePath);
    const safeName = filename.replace(/[^\w.\-]/g, "_").slice(0, 80);

    // SHA-256 of the original (streamed) — the restore identity check
    const fileSha = row?.sha256 || (await sha256File(filePath));
    const totalChunks = Math.max(1, Math.ceil(sizeBytes / cfg.chunkSizeBytes));

    // transaction-safe row creation/resume
    row = await db.telegramClip.upsert({
      where: { clipKind_clipId: { clipKind: kind, clipId } },
      create: {
        clipKind: kind, clipId, originalFilename: filename, originalPath: filePath,
        sizeBytes, sha256: fileSha, totalChunks, chunkSizeBytes: cfg.chunkSizeBytes,
        status: "uploading", error: null,
      },
      update: { status: "uploading", error: null, totalChunks, sizeBytes, sha256: fileSha, originalPath: filePath },
    });
    await tcseLog(ref, "info", `بدا الرفع لتيليجرام: ${filename} (${(sizeBytes / 1024 / 1024).toFixed(1)}MB → ${totalChunks} أجزاء)`);

    // chunk rows (kept on resume so uploaded parts are never re-sent)
    const existing = await db.telegramChunk.findMany({ where: { clipRowId: row.id }, orderBy: { index: "asc" } });
    const haveIndexes = new Set(existing.map((c) => c.index));
    for (let i = 1; i <= totalChunks; i++) {
      if (!haveIndexes.has(i)) {
        await db.telegramChunk.create({ data: { clipRowId: row.id, index: i, status: "pending" } });
      }
    }
    setProgress(ref, { kind: "upload", percent: 0, chunksDone: existing.filter((c) => c.status === "uploaded").length, chunksTotal: totalChunks });

    // bounded buffer reused for every chunk (RAM stays flat)
    const buf = Buffer.allocUnsafe(cfg.chunkSizeBytes);
    const handle = await fsp.open(filePath, "r");
    try {
      for (let i = 1; i <= totalChunks; i++) {
        const chunkRow = await db.telegramChunk.findUnique({ where: { clipRowId_index: { clipRowId: row.id, index: i } } });
        if (chunkRow?.status === "uploaded" && chunkRow.fileId) {
          // duplicate-upload prevention: cheap validity probe, re-upload only if dead
          try {
            await tgGetFile(cfg.token, chunkRow.fileId);
            continue;
          } catch {
            await tcseLog(ref, "warn", `الجزء ${i} راه عند تيليجرام ولكن fileId مات — غادي نعاودو نرفعو`);
          }
        }
        const start = (i - 1) * cfg.chunkSizeBytes;
        const len = Math.min(cfg.chunkSizeBytes, sizeBytes - start);
        const { bytesRead } = await handle.read(buf, 0, len, start);
        if (bytesRead !== len) throw new Error(`قراءة جزء ${i} ناقصة (${bytesRead}/${len})`);
        const slice = buf.subarray(0, bytesRead);
        const chunkSha = sha256Buf(slice);
        const partName = `${safeName}.part_${String(i).padStart(3, "0")}`;

        await db.telegramChunk.update({
          where: { clipRowId_index: { clipRowId: row.id, index: i } },
          data: { status: "uploading", attempts: (chunkRow?.attempts ?? 0) + 1, sizeBytes: bytesRead, sha256: chunkSha, error: null },
        });
        const sent = await tgSendDocument(cfg.token, cfg.chatId, slice, partName,
          `📦 ${safeName} — part_${String(i).padStart(3, "0")}/${String(totalChunks).padStart(3, "0")} · ${(bytesRead / 1024 / 1024).toFixed(1)}MB · TCSE`);
        if (!sent.document?.file_id) throw new Error(`تيليجرام رجع بلا file_id للجزء ${i}`);
        await db.telegramChunk.update({
          where: { clipRowId_index: { clipRowId: row.id, index: i } },
          data: {
            status: "uploaded", fileId: sent.document.file_id, fileUniqueId: sent.document.file_unique_id ?? null,
            messageId: sent.message_id, uploadedAt: new Date(), error: null,
          },
        });
        const done = await db.telegramChunk.count({ where: { clipRowId: row.id, status: "uploaded" } });
        await db.telegramClip.update({ where: { id: row.id }, data: { uploadedChunks: done } });
        setProgress(ref, { kind: "upload", percent: Math.round((done / totalChunks) * 100), chunksDone: done, chunksTotal: totalChunks });
        if (i % 5 === 0 || i === totalChunks) {
          await tcseLog(ref, "info", `الجزء ${i}/${totalChunks} تنرفع ✅ (${done}/${totalChunks})`);
        }
      }
    } finally {
      await handle.close();
    }

    // ── FINAL VERIFICATION before trusting remote storage ──
    const uploaded = await db.telegramChunk.findMany({ where: { clipRowId: row.id, status: "uploaded" } });
    if (uploaded.length !== totalChunks) {
      throw new Error(`التحقق فشل: ${uploaded.length}/${totalChunks} أجزاء فقط — ما غاديش نحيدو النسخة المحلية`);
    }
    const ordered = uploaded.sort((a, b) => a.index - b.index);
    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i].index !== i + 1) throw new Error(`ترتيب الأجزاء ماشي صحيح عند ${i + 1}`);
    }

    const deleteLocal = opts.deleteLocalAfter ?? cfg.deleteLocalAfterUpload;
    if (deleteLocal) {
      await fsp.unlink(filePath).catch(() => undefined);
      const gone = !fs.existsSync(filePath);
      await db.telegramClip.update({
        where: { id: row.id },
        data: {
          status: "stored", uploadedChunks: totalChunks, uploadedAt: new Date(), error: null,
          localDeleted: gone,
        },
      });
      await tcseLog(ref, "ok", `تخزن كامل فتيليجرام ✅ ${totalChunks} أجزاء · SHA-256 ${fileSha.slice(0, 12)}… ${gone ? "· النسخة المحلية تحيدات (تفرغ الديسك 🧹)" : ""}`);
    } else {
      await db.telegramClip.update({
        where: { id: row.id },
        data: { status: "stored", uploadedChunks: totalChunks, uploadedAt: new Date(), error: null, localDeleted: false },
      });
      await tcseLog(ref, "ok", `تخزن كامل فتيليجرام ✅ ${totalChunks} أجزاء (النسخة المحلية باقة)`);
    }
    clearProgress(ref);
    return { ok: true, chunks: totalChunks, bytes: sizeBytes };
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    await db.telegramClip.update({ where: { id: row!.id }, data: { status: "failed", error: message } }).catch(() => undefined);
    await tcseLog(ref, "err", `فشل الرفع: ${message}`);
    clearProgress(ref);
    return { ok: false, error: message };
  } finally {
    inflight().delete(ref);
  }
}

/** Non-blocking background upload (safe to call from pipeline ticks). */
export function queueTcseUpload(kind: TcseKind, clipId: string): void {
  void (async () => {
    const cfg = await tcseConfig();
    if (!cfg.enabled) return; // ON-DEMAND guard — feature OFF → zero behavior change
    await uploadClipToTelegram(kind, clipId).catch((err) => console.error("[tcse] background upload:", err));
  })();
}

// ── RESTORE: verify → download in order → reassemble → SHA check ────────────

export interface TcseRestoreResult {
  ok: boolean;
  path?: string;
  fromCache?: boolean;
  skipped?: "disabled" | "not-stored" | "local-exists";
  error?: string;
}

/**
 * Bring the exact original bytes back to disk.
 * Steps: ordering verified from DB → chunks downloaded one-by-one (each
 * chunk SHA-256-checked) → streamed to disk → final size + SHA-256
 * verification. Throws on ANY mismatch — callers must never publish a
 * restored file that did not pass.
 */
export async function restoreClipFromTelegram(
  kind: TcseKind,
  clipId: string,
  opts: { force?: boolean } = {}
): Promise<TcseRestoreResult> {
  const cfg = await tcseConfig();
  const ref = tcseRef(kind, clipId);
  if (!cfg.enabled) return { ok: false, skipped: "disabled" };
  if (!tcseConfigured(cfg)) return { ok: false, error: "تيليجرام ماشي مربوط" };
  if (inflight().has(ref)) return { ok: false, error: "عملية أخرى خدامة على هاد الكليب دابا" };

  const row = await db.telegramClip.findUnique({
    where: { clipKind_clipId: { clipKind: kind, clipId } },
    include: { chunks: { orderBy: { index: "asc" } } },
  });
  if (!row || row.status !== "stored") {
    return { ok: false, skipped: "not-stored", error: row ? `ماشي مخزن كامل (${row.uploadedChunks}/${row.totalChunks})` : "هاد الكليب عمرو ما تخزن فتيليجرام" };
  }

  const clip = await resolveClip(kind, clipId);
  const originalPath = clip?.path || row.originalPath;
  if (!opts.force && originalPath && fs.existsSync(originalPath)) {
    return { ok: true, path: originalPath, fromCache: true, skipped: "local-exists" };
  }
  // already-restored copy present & right size → reuse it (no re-download)
  if (!opts.force && row.restoredPath && fs.existsSync(row.restoredPath)) {
    const st = await fsp.stat(row.restoredPath);
    if (st.size === row.sizeBytes) return { ok: true, path: row.restoredPath, fromCache: true };
    await fsp.unlink(row.restoredPath).catch(() => undefined);
  }

  inflight().add(ref);
  setProgress(ref, { kind: "restore", percent: 0, chunksDone: 0, chunksTotal: row.totalChunks });
  const safeName = row.originalFilename.replace(/[^\w.\-]/g, "_").slice(0, 80);
  const restoreDir = path.join(TMP_DIR, "tcse-restore");
  await fsp.mkdir(restoreDir, { recursive: true });
  const destPath = path.join(restoreDir, `${Date.now()}_${safeName}`);

  // disk space guard
  try {
    const stfs = await fsp.statfs(restoreDir);
    const freeBytes = Number(stfs.bavail) * Number(stfs.bsize);
    if (freeBytes < row.sizeBytes * 1.1) {
      return { ok: false, error: `الديسك عامر — خاص ${((row.sizeBytes * 1.1) / 1024 / 1024 / 1024).toFixed(2)}GB و ما كاين غير ${(freeBytes / 1024 / 1024 / 1024).toFixed(2)}GB` };
    }
  } catch { /* statfs unsupported → skip guard */ }

  try {
    // ordering verification BEFORE any download
    const chunks = row.chunks;
    if (chunks.length !== row.totalChunks) throw new Error(`الأجزاء المسجلة ${chunks.length} ≠ المتوقعة ${row.totalChunks}`);
    for (let i = 0; i < chunks.length; i++) {
      if (chunks[i].index !== i + 1) throw new Error(`ترتيب الأجزاء خاسر عند الموضع ${i + 1}`);
      if (chunks[i].status !== "uploaded" || !chunks[i].fileId) throw new Error(`الجزء ${i + 1} ماشي مرفوع — رفض الاسترجاع`);
    }

    await tcseLog(ref, "info", `بدا الاسترجاع من تيليجرام: ${row.totalChunks} أجزاء → ${path.basename(destPath)}`);
    const out = fs.createWriteStream(destPath, { flags: "w" });
    let restoredBytes = 0;
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const data = await tgDownloadFile(cfg.token, chunk.fileId!);
      if (chunk.sizeBytes && data.length !== chunk.sizeBytes) {
        throw new Error(`حجم الجزء ${i + 1} ما تطابقش (تيليجرام ${data.length} ≠ مسجل ${chunk.sizeBytes})`);
      }
      const gotSha = sha256Buf(data);
      if (chunk.sha256 && gotSha !== chunk.sha256) {
        throw new Error(`SHA-256 ديال الجزء ${i + 1} ما تطابقش — الملف فاسد، الاسترجاع تلغى`);
      }
      if (!out.write(data)) await new Promise<void>((r) => out.once("drain", r));
      restoredBytes += data.length;
      setProgress(ref, { kind: "restore", percent: Math.round(((i + 1) / chunks.length) * 100), chunksDone: i + 1, chunksTotal: chunks.length });
    }
    await new Promise<void>((resolve, reject) => { out.end(() => resolve()); out.on("error", reject); });

    // FINAL identity verification: size + SHA-256 of the reassembled file
    const st = await fsp.stat(destPath);
    if (st.size !== row.sizeBytes) {
      await fsp.unlink(destPath).catch(() => undefined);
      throw new Error(`الحجم النهائي ما تطابقش (${st.size} ≠ ${row.sizeBytes}) — الملف تحيد`);
    }
    const finalSha = await sha256File(destPath);
    if (finalSha !== row.sha256) {
      await fsp.unlink(destPath).catch(() => undefined);
      await db.telegramClip.update({ where: { id: row.id }, data: { error: `SHA-256 mismatch عند الاسترجاع (${finalSha.slice(0, 12)}…)` } }).catch(() => undefined);
      throw new Error(`SHA-256 النهائي ما تطابقش مع الأصلي — الاسترجاع رفض والملف المؤقت تحيد`);
    }
    await db.telegramClip.update({ where: { id: row.id }, data: { restoredPath: destPath, restoredAt: new Date(), error: null } });
    // keep clip.path pointing at the ORIGINAL path; publish callers use the returned path
    await tcseLog(ref, "ok", `الاسترجاع كمّل ✅ ${(restoredBytes / 1024 / 1024).toFixed(1)}MB · SHA-256 متطابق مع الأصلي`);
    clearProgress(ref);
    return { ok: true, path: destPath };
  } catch (err) {
    await fsp.unlink(destPath).catch(() => undefined);
    const message = (err as Error).message ?? String(err);
    await db.telegramClip.update({ where: { id: row.id }, data: { error: message } }).catch(() => undefined);
    await tcseLog(ref, "err", `فشل الاسترجاع: ${message}`);
    clearProgress(ref);
    return { ok: false, error: message };
  } finally {
    inflight().delete(ref);
  }
}

// ── publish integration helpers (used by pipeline/scheduler/publish route) ──

/**
 * Ensure a usable local file before publishing.
 *  - feature OFF  → returns clip.path untouched (workflow 100% unchanged)
 *  - file present → returns it as-is
 *  - file gone + stored remotely → restores + verifies, returns new path
 * Throws with a clear Arabic error when nothing can satisfy publishing.
 */
export async function ensureClipFileForPublish(kind: TcseKind, clipId: string): Promise<{ path: string; restored: boolean }> {
  const clip = await resolveClip(kind, clipId);
  if (!clip) throw new Error("الكليب غير موجود");
  if (clip.path && fs.existsSync(clip.path)) return { path: clip.path, restored: false };
  const cfg = await tcseConfig();
  if (!cfg.enabled) {
    throw new Error("الملف المحلي غير موجود (و تيليجرام سحابي مطفي)");
  }
  const res = await restoreClipFromTelegram(kind, clipId);
  if (!res.ok || !res.path) {
    throw new Error(`ماقدرناش نرجعو الفيديو من تيليجرام: ${res.error ?? res.skipped}`);
  }
  return { path: res.path, restored: !res.fromCache };
}

/**
 * Called AFTER a successful YouTube upload: delete the restored temp copy
 * (never the original that was still on disk).
 */
export async function afterPublishCleanup(kind: TcseKind, clipId: string): Promise<void> {
  const cfg = await tcseConfig();
  if (!cfg.enabled) return;
  const row = await db.telegramClip.findUnique({ where: { clipKind_clipId: { clipKind: kind, clipId } } });
  if (!row?.restoredPath) return;
  if (!row.localDeleted) {
    // the original file is still on disk (restore returned it as-is) — keep it
    await db.telegramClip.update({ where: { id: row.id }, data: { restoredPath: null, restoredAt: null } }).catch(() => undefined);
    return;
  }
  await fsp.unlink(row.restoredPath).catch(() => undefined);
  await db.telegramClip.update({ where: { id: row.id }, data: { restoredPath: null, restoredAt: null } }).catch(() => undefined);
  await tcseLog(tcseRef(kind, clipId), "info", "النسخة المسترجعة تحيدات بعد نشر يوتوب ناجح 🧹");
}

/** Delete the ORIGINAL local file of a stored clip (manual disk-free button). */
export async function deleteStoredClipLocal(kind: TcseKind, clipId: string): Promise<{ ok: boolean; error?: string }> {
  const row = await db.telegramClip.findUnique({ where: { clipKind_clipId: { clipKind: kind, clipId } } });
  if (!row || row.status !== "stored") return { ok: false, error: "خاصو يكون مخزن كامل فتيليجرام قبل ما نحيدو النسخة المحلية" };
  if (!fs.existsSync(row.originalPath)) {
    await db.telegramClip.update({ where: { id: row.id }, data: { localDeleted: true } }).catch(() => undefined);
    return { ok: true };
  }
  await fsp.unlink(row.originalPath).catch((e) => ({ ok: false, error: (e as Error).message }));
  if (fs.existsSync(row.originalPath)) return { ok: false, error: "ماقدرناش نحيدو الملف المحلي" };
  await db.telegramClip.update({ where: { id: row.id }, data: { localDeleted: true } }).catch(() => undefined);
  await tcseLog(tcseRef(kind, clipId), "ok", "النسخة المحلية تحيدات — الفيديو كامل محفوظ فتيليجرام 🧹");
  return { ok: true };
}

// ── retry / recovery / retention ─────────────────────────────────────────────

/** Retry every failed transfer (resumes; uploaded chunks are not re-sent). */
export async function retryFailedTransfers(): Promise<{ attempted: number; ok: number; failed: number }> {
  const failed = await db.telegramClip.findMany({ where: { status: { in: ["failed", "pending"] } }, orderBy: { updatedAt: "asc" } });
  let ok = 0, fail = 0;
  for (const row of failed) {
    const res = await uploadClipToTelegram(row.clipKind as TcseKind, row.clipId);
    if (res.ok) ok++; else fail++;
  }
  return { attempted: failed.length, ok, failed: fail };
}

/**
 * Startup recovery: rows stuck in "uploading" from a crashed process are
 * reset so the retry button can resume them (uploaded chunks kept).
 * Also clears restored temp copies left over from a previous run.
 */
export async function recoverInterrupted(): Promise<{ resetUploads: number; cleanedRestores: number }> {
  const stale = await db.telegramClip.findMany({ where: { status: "uploading" } });
  let resetUploads = 0;
  for (const row of stale) {
    if (tcseInFlight(row.clipKind as TcseKind, row.clipId)) continue;
    await db.telegramChunk.updateMany({ where: { clipRowId: row.id, status: "uploading" }, data: { status: "pending", error: "قُطع بسبب إعادة تشغيل السيرفر" } });
    await db.telegramClip.update({ where: { id: row.id }, data: { status: "failed", error: "الرفع تقطع (restart) — دوز «عاود الفاشلين» باش يكمل" } }).catch(() => undefined);
    await tcseLog(tcseRef(row.clipKind as TcseKind, row.clipId), "warn", "تعافى من انقطاع — الحالة رجعت للطابور (الأجزاء المرفوعة محفوظة)");
    resetUploads++;
  }
  // restored temp copies from a previous process (safety cleanup >2h old)
  const restored = await db.telegramClip.findMany({ where: { restoredPath: { not: null } } });
  let cleanedRestores = 0;
  for (const row of restored) {
    if (!row.restoredPath) continue;
    const ageOk = row.restoredAt && Date.now() - row.restoredAt.getTime() > 2 * 3600_000;
    if (row.localDeleted && ageOk) {
      await fsp.unlink(row.restoredPath).catch(() => undefined);
      await db.telegramClip.update({ where: { id: row.id }, data: { restoredPath: null, restoredAt: null } }).catch(() => undefined);
      cleanedRestores++;
    } else if (!fs.existsSync(row.restoredPath)) {
      await db.telegramClip.update({ where: { id: row.id }, data: { restoredPath: null, restoredAt: null } }).catch(() => undefined);
    }
  }
  return { resetUploads, cleanedRestores };
}

/**
 * Retention: delete remote chunks (via deleteMessage) + DB rows for clips
 * older than the configured window (0 = keep forever).
 */
export async function applyTcseRetention(): Promise<{ deleted: number; kept: number }> {
  const cfg = await tcseConfig();
  if (!cfg.enabled || cfg.retentionDays <= 0) return { deleted: 0, kept: 0 };
  const cutoff = Date.now() - cfg.retentionDays * 86_400_000;
  const rows = await db.telegramClip.findMany({ where: { uploadedAt: { lt: new Date(cutoff) } }, include: { chunks: true } });
  let deleted = 0;
  for (const row of rows) {
    const ref = tcseRef(row.clipKind as TcseKind, row.clipId);
    for (const ch of row.chunks) {
      if (ch.messageId) await tgDeleteMessage(cfg.token, cfg.chatId, ch.messageId);
    }
    // remove restored copy too if any
    if (row.restoredPath) await fsp.unlink(row.restoredPath).catch(() => undefined);
    await db.telegramClip.delete({ where: { id: row.id } }).catch(() => undefined);
    await tcseLog(ref, "info", `انتهاء مدة الاحتفاظ (${cfg.retentionDays} يوم) — الأجزاء تحيدو من تيليجرام`);
    deleted++;
  }
  return { deleted, kept: (await db.telegramClip.count()) };
}

/** Purge one clip entirely: remote messages + DB row + restored copy. */
export async function purgeStoredClip(kind: TcseKind, clipId: string): Promise<{ ok: boolean; error?: string }> {
  const cfg = await tcseConfig();
  const row = await db.telegramClip.findUnique({ where: { clipKind_clipId: { clipKind: kind, clipId } }, include: { chunks: true } });
  if (!row) return { ok: false, error: "غير موجود" };
  for (const ch of row.chunks) {
    if (ch.messageId) await tgDeleteMessage(cfg.token, cfg.chatId, ch.messageId).catch(() => undefined);
  }
  if (row.restoredPath) await fsp.unlink(row.restoredPath).catch(() => undefined);
  await db.telegramClip.delete({ where: { id: row.id } }).catch(() => undefined);
  await tcseLog(tcseRef(kind, clipId), "info", "تسحب من تيليجرام وتمسح السجلات");
  return { ok: true };
}

// ── round-trip self-test (dashboard "اختبار" button) ─────────────────────────

export interface TcseTestResult {
  ok: boolean;
  steps: { name: string; ok: boolean; detail: string; ms?: number }[];
}

/** Upload → download → SHA-verify → delete a small random blob through the real chat. */
export async function tcseRoundTripTest(): Promise<TcseTestResult> {
  const cfg = await tcseConfig();
  const steps: TcseTestResult["steps"] = [];
  const mark = (name: string, ok: boolean, detail: string, ms?: number) => steps.push({ name, ok, detail, ms });
  if (!cfg.enabled) return { ok: false, steps: [{ name: "enabled", ok: false, detail: "الميزة مطفية — شعل «Telegram Cloud Storage» أولاً" }] };
  if (!tcseConfigured(cfg)) return { ok: false, steps: [{ name: "config", ok: false, detail: "التوكن ولا chat_id ناقصين — دوز «رصد المحادثة»" }] };

  const payload = crypto.randomBytes(512 * 1024); // 512KB test blob
  const sha = crypto.createHash("sha256").update(payload).digest("hex");
  const name = `tcse-test-${Date.now()}.bin`;

  const t0 = Date.now();
  try {
    const sent = await tgSendDocument(cfg.token, cfg.chatId, payload, name, "TCSE round-trip test");
    mark("upload", true, `تنرفع ${payload.length} بايت → message ${sent.message_id}`, Date.now() - t0);
    const t1 = Date.now();
    const back = await tgDownloadFile(cfg.token, sent.document!.file_id);
    mark("download", true, `تجلب ${back.length} بايت`, Date.now() - t1);
    const gotSha = sha256Buf(back);
    mark("sha256", gotSha === sha, gotSha === sha ? `متطابق ${sha.slice(0, 16)}…` : `اختلاف! متوقع ${sha.slice(0, 16)}… وجبنا ${gotSha.slice(0, 16)}…`);
    const del = await tgDeleteMessage(cfg.token, cfg.chatId, sent.message_id);
    mark("cleanup", del, del ? "رسالة الاختبار تحيدات" : "ماقدرناش نحيدو الرسالة (عادي — حيداتها يدوياً)");
    return { ok: steps.every((s) => s.ok), steps };
  } catch (err) {
    mark("error", false, (err as Error).message);
    return { ok: false, steps };
  }
}

// ── status snapshot for the dashboard / API ──────────────────────────────────

export interface TcseStatus {
  enabled: boolean;
  configured: boolean;
  connection: ConnCache | null;
  chatId: string;
  chunkSizeMb: number;
  deleteLocalAfterUpload: boolean;
  retentionDays: number;
  controlBot: { configured: boolean; running: boolean; adminPaired: boolean };
  counts: { clips: number; chunks: number; storedBytesMb: number; failed: number; storedClips: number };
  transfers: { ref: string; kind: string; percent: number; chunksDone: number; chunksTotal: number; kindOp: string }[];
  diskFreeGb: number;
  logs: { ts: string; clipRef: string; level: string; message: string }[];
}

export async function tcseStatusSnapshot(): Promise<TcseStatus> {
  const cfg = await tcseConfig();
  const [clipCount, storedClips, failedCount, chunksAgg, logs] = await Promise.all([
    db.telegramClip.count(),
    db.telegramClip.count({ where: { status: "stored" } }),
    db.telegramClip.count({ where: { status: "failed" } }),
    db.telegramChunk.aggregate({ _count: { _all: true } }).then((a) => a._count._all),
    db.telegramLog.findMany({ orderBy: { createdAt: "desc" }, take: 40 }),
  ]);
  const sizeAgg = await db.telegramClip.aggregate({ _sum: { sizeBytes: true } }).then((a) => a._sum.sizeBytes ?? 0);
  const transfers = [...progressMap().entries()].map(([ref, p]) => ({
    ref,
    kind: ref.split(":")[0],
    kindOp: p.kind,
    percent: p.percent,
    chunksDone: p.chunksDone,
    chunksTotal: p.chunksTotal,
  }));
  let diskFreeGb = 0;
  try {
    const stfs = await fsp.statfs(os.tmpdir());
    diskFreeGb = Math.round((Number(stfs.bavail) * Number(stfs.bsize)) / 1024 / 1024 / 1024 * 10) / 10;
  } catch { /* ignore */ }
  let conn: ConnCache | null = null;
  if (cfg.token) conn = await tcseConnection();
  const [botMod, settingsNow] = await Promise.all([import("./bot"), getSettings()]);
  const botState = botMod.controlBotState();
  return {
    enabled: cfg.enabled,
    configured: tcseConfigured(cfg),
    connection: conn,
    chatId: cfg.chatId ? cfg.chatId : "",
    chunkSizeMb: Math.round(cfg.chunkSizeBytes / 1024 / 1024),
    deleteLocalAfterUpload: cfg.deleteLocalAfterUpload,
    retentionDays: cfg.retentionDays,
    controlBot: { configured: Boolean(settingsNow.tgControlBotToken), running: botState.running, adminPaired: botState.adminPaired },
    counts: {
      clips: clipCount,
      chunks: chunksAgg,
      storedBytesMb: Math.round(sizeAgg / 1024 / 1024 * 10) / 10,
      failed: failedCount,
      storedClips,
    },
    transfers,
    diskFreeGb,
    logs: logs.map((l) => ({ ts: l.createdAt.toISOString(), clipRef: l.clipRef, level: l.level, message: l.message })),
  };
}
