/**
 * 📦 TCSE — Telegram Bot API client (storage engine transport layer).
 *
 * Thin, dependency-free client over https://api.telegram.org with:
 *  - retry + exponential backoff (respects Telegram's retry_after on 429)
 *  - multipart sendDocument for binary chunks (streamed from a bounded
 *    in-memory slice — never the whole video)
 *  - getFile + file download (standard Bot API limit: 20MB per file —
 *    our 19MB chunks stay safely under it)
 *  - optional Local Bot API Server support via TELEGRAM_LOCAL_API_URL
 *    (removes the 20MB download / 50MB upload caps when self-hosted)
 *
 * SECURITY: tokens are read from env/settings only, never logged.
 */

const API_BASE = process.env.TELEGRAM_LOCAL_API_URL?.trim().replace(/\/$/, "")
  || "https://api.telegram.org";

export const USING_LOCAL_BOT_API = Boolean(process.env.TELEGRAM_LOCAL_API_URL?.trim());

export interface TgApiError extends Error {
  code?: number;
  retryAfterMs?: number;
}

function makeError(message: string, code?: number, retryAfterMs?: number): TgApiError {
  const e = new Error(message) as TgApiError;
  e.code = code;
  e.retryAfterMs = retryAfterMs;
  return e;
}

export interface TgResult<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number; migrate_to_chat_id?: number };
}

/** Sleep helper. */
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Call a Telegram Bot API method with retry + exponential backoff.
 * 429 responses honour `retry_after`; 5xx and network errors back off.
 * 4xx (bad token, bad chat…) are NOT retried — they are permanent.
 */
export async function tgCall<T = unknown>(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  opts: { attempts?: number; baseMs?: number; timeoutMs?: number } = {}
): Promise<T> {
  const attempts = opts.attempts ?? 4;
  const baseMs = opts.baseMs ?? 900;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  let lastErr: TgApiError | null = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${API_BASE}/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as TgResult<T>;
      if (data.ok) return data.result as T;
      const code = data.error_code ?? res.status;
      const retryAfter = data.parameters?.retry_after;
      // permanent errors → throw immediately
      if (code === 401 || code === 403 || code === 404 || (code === 400 && !retryAfter)) {
        throw makeError(data.description || `Telegram API ${method} failed (HTTP ${code})`, code, retryAfter ? retryAfter * 1000 : undefined);
      }
      lastErr = makeError(data.description || `Telegram API ${method} failed (HTTP ${code})`, code, retryAfter ? retryAfter * 1000 : undefined);
    } catch (err) {
      const e = err as TgApiError;
      if (e.code) { // classified permanent error above
        throw e;
      }
      lastErr = makeError(`${method} network error: ${e.message ?? String(err)}`);
    }
    if (i < attempts - 1) {
      const backoff = lastErr?.retryAfterMs ?? baseMs * Math.pow(2, i);
      await sleep(Math.min(backoff, 30_000));
    }
  }
  throw lastErr ?? makeError(`${method} failed after ${attempts} attempts`);
}

/** getMe — used for connection status checks. */
export async function tgGetMe(token: string): Promise<{ id: number; username?: string; first_name?: string }> {
  return tgCall(token, "getMe", {}, { attempts: 2, timeoutMs: 15_000 });
}

/**
 * Upload one binary chunk as a document.
 * `data` must be a bounded slice (≤ chunkSize) — the engine reads byte
 * ranges from disk one at a time so RAM stays flat.
 */
export async function tgSendDocument(
  token: string,
  chatId: string,
  data: Buffer,
  filename: string,
  caption?: string
): Promise<{ message_id: number; document?: { file_id: string; file_unique_id: string; file_size?: number } }> {
  const attempts = 3;
  let lastErr: Error | null = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const form = new FormData();
      // Blob keeps this slice in memory once (≤19MB) — acceptable & bounded
      const blob = new Blob([new Uint8Array(data)], { type: "application/octet-stream" });
      form.append("chat_id", chatId);
      form.append("document", blob, filename);
      if (caption) form.append("caption", caption.slice(0, 900));
      form.append("disable_content_type_detection", "true");
      const res = await fetch(`${API_BASE}/bot${token}/sendDocument`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(300_000),
      });
      const json = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as TgResult<{ message_id: number; document?: { file_id: string; file_unique_id: string; file_size?: number } }>;
      if (json.ok && json.result) return json.result;
      const code = json.error_code ?? res.status;
      const retryAfter = json.parameters?.retry_after;
      if (code === 401 || code === 403 || code === 404) {
        throw makeError(json.description || `sendDocument failed (HTTP ${code})`, code);
      }
      lastErr = makeError(json.description || `sendDocument failed (HTTP ${code})`, code, retryAfter ? retryAfter * 1000 : undefined);
    } catch (err) {
      const e = err as TgApiError;
      if (e.code === 401 || e.code === 403 || e.code === 404) throw e;
      lastErr = e;
    }
    if (i < attempts - 1) {
      const backoff = (lastErr as TgApiError)?.retryAfterMs ?? 1500 * Math.pow(2, i);
      await sleep(Math.min(backoff, 30_000));
    }
  }
  throw lastErr ?? makeError("sendDocument failed");
}

export interface TgFileInfo {
  file_id: string;
  file_unique_id: string;
  file_size?: number;
  file_path?: string;
}

/** getFile — resolves the download path for a stored chunk. */
export async function tgGetFile(token: string, fileId: string): Promise<TgFileInfo> {
  return tgCall<TgFileInfo>(token, "getFile", { file_id: fileId }, { attempts: 3, timeoutMs: 30_000 });
}

/**
 * Download a stored file by file_id → Buffer (bounded by chunk size).
 * Verifies HTTP status and empty payloads; caller verifies SHA-256.
 */
export async function tgDownloadFile(token: string, fileId: string): Promise<Buffer> {
  const info = await tgGetFile(token, fileId);
  if (!info.file_path) throw makeError("getFile returned no file_path (file expired or deleted?)");
  if (info.file_size && info.file_size > 20 * 1024 * 1024 && !USING_LOCAL_BOT_API) {
    throw makeError(
      `File is ${(info.file_size / 1024 / 1024).toFixed(1)}MB — above the 20MB standard Bot API download limit. ` +
      "Set TELEGRAM_LOCAL_API_URL to a Local Bot API Server to lift this cap."
    );
  }
  const url = `${API_BASE}/file/bot${token}/${info.file_path}`;
  const attempts = 3;
  let lastErr: Error | null = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw makeError(`file download HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) throw makeError("empty download body");
      return buf;
    } catch (err) {
      lastErr = err as Error;
    }
    if (i < attempts - 1) await sleep(1200 * Math.pow(2, i));
  }
  throw lastErr ?? makeError("file download failed");
}

/** getUpdates — long-poll helper (pairing + control bot loop). */
export async function tgGetUpdates(
  token: string,
  offset: number,
  timeoutSec: number
): Promise<unknown[]> {
  const res = await fetch(`${API_BASE}/bot${token}/getUpdates?offset=${offset}&timeout=${timeoutSec}&allowed_updates=${encodeURIComponent(JSON.stringify(["message", "callback_query"]))}`, {
    signal: AbortSignal.timeout((timeoutSec + 15) * 1000),
  });
  const json = (await res.json().catch(() => ({ ok: false, result: [] }))) as TgResult<unknown[]>;
  if (!json.ok) throw makeError(json.description || `getUpdates HTTP ${res.status}`);
  return json.result ?? [];
}

/** sendMessage with optional inline keyboard. */
export async function tgSendMessage(
  token: string,
  chatId: string,
  text: string,
  keyboard?: { inline_keyboard: { text: string; callback_data: string }[][] }
): Promise<{ message_id: number }> {
  return tgCall(token, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(keyboard ? { reply_markup: keyboard } : {}),
  }, { attempts: 2, timeoutMs: 20_000 });
}

/** answerCallbackQuery — acknowledge button presses (stops the spinner). */
export async function tgAnswerCallback(token: string, callbackQueryId: string, text?: string): Promise<void> {
  try {
    await tgCall(token, "answerCallbackQuery", { callback_query_id: callbackQueryId, ...(text ? { text } : {}) }, { attempts: 1, timeoutMs: 10_000 });
  } catch { /* non-fatal */ }
}

/** deleteMessage — used by retention/cleanup of expired remote chunks. */
export async function tgDeleteMessage(token: string, chatId: string, messageId: number): Promise<boolean> {
  try {
    await tgCall(token, "deleteMessage", { chat_id: chatId, message_id: messageId }, { attempts: 2, timeoutMs: 15_000 });
    return true;
  } catch {
    return false; // message older than 48h cannot be deleted by bots
  }
}
