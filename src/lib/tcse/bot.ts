/**
 * 🤖 TCSE — Telegram Control Bot (@gtavis_bot).
 *
 * Keeps the SERVER CONNECTED to the Telegram Bot API with a long-polling
 * loop (survives restarts via offset persistence). The owner gets a
 * polished Arabic inline-menu bot: status, storage controls, clip list,
 * restore, retry, roundtrip test — plus free-text AI commands answered
 * by GLM (AI commands straight from Telegram, no studio needed).
 *
 * SECURITY: only the paired admin chat (first /start after setup) may
 * issue commands. Tokens never leave the server.
 */
import { db } from "@/lib/db";
import { getSettings, saveSettings } from "@/lib/settings";
import { glmChat } from "@/lib/glm";
import {
  tcseConfig, tcseStatusSnapshot, uploadClipToTelegram, restoreClipFromTelegram,
  retryFailedTransfers, tcseRoundTripTest, recoverInterrupted,
  type TcseKind,
} from "./engine";
import { tgGetUpdates, tgSendMessage, tgAnswerCallback, tgGetMe } from "./telegram";

interface TgChat { id: number; type?: string; title?: string; first_name?: string }
interface TgMessage { message_id: number; chat: TgChat; text?: string }
interface TgCallbackQuery { id: string; data?: string; message?: TgMessage }
interface TgUpdate { update_id: number; message?: TgMessage; callback_query?: TgCallbackQuery }

interface BotState {
  running: boolean;
  gen: number;
  adminPaired: boolean;
  lastPollAt: number;
  lastError?: string;
  botUsername?: string;
}

const globalForBot = globalThis as unknown as { __tcseBot?: BotState };

function state(): BotState {
  return (globalForBot.__tcseBot ??= { running: false, gen: 0, adminPaired: false, lastPollAt: 0 });
}

/** Read-only snapshot for the dashboard/API. */
export function controlBotState(): { running: boolean; adminPaired: boolean; lastPollAt: number; botUsername?: string } {
  const s = state();
  return { running: s.running, adminPaired: s.adminPaired, lastPollAt: s.lastPollAt, botUsername: s.botUsername };
}

const OFFSET_KEY = "tgBotOffset";

async function getOffset(): Promise<number> {
  const row = await db.setting.findUnique({ where: { key: OFFSET_KEY } });
  return row ? Number(row.value) || 0 : 0;
}

async function setOffset(v: number): Promise<void> {
  await db.setting.upsert({ where: { key: OFFSET_KEY }, update: { value: String(v) }, create: { key: OFFSET_KEY, value: String(v) } }).catch(() => undefined);
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ── menus ────────────────────────────────────────────────────────────────────

const MAIN_MENU = { inline_keyboard: [
  [
    { text: "📊 الحالة", callback_data: "cb:status" },
    { text: "📦 تخزين تيليجرام", callback_data: "cb:storage" },
  ],
  [
    { text: "🎬 الكليبات المخزنة", callback_data: "cb:clips" },
    { text: "🔁 عاود الفاشلين", callback_data: "cb:retry" },
  ],
  [
    { text: "🧪 اختبار رفع/جلب", callback_data: "cb:test" },
    { text: "🤖 أمر AI", callback_data: "cb:ai" },
  ],
] };
async function statusText(): Promise<string> {
  const st = await tcseStatusSnapshot();
  const conn = st.connection;
  const lines = [
    "<b>📊 حالة الاستوديو</b>",
    "",
    `<b>تيليجرام سحابي:</b> ${st.enabled ? "🟢 شاغل" : "🔴 طافي"}`,
    `<b>بوت التخزين:</b> ${conn?.ok ? `🟢 متصل (@${esc(conn.username ?? "")})` : `🔴 ${esc(conn?.error ?? "غير مربوط")}`}`,
    `<b>بوت التحكم:</b> ${st.controlBot.configured ? (st.controlBot.running ? "🟢 خدام" : "🟡 مربوط (loop ماشي شغال)") : "🔴 غير مربوط"}`,
    "",
    `<b>كليبات مخزنة:</b> ${st.counts.storedClips}/${st.counts.clips}`,
    `<b>أجزاء (chunks):</b> ${st.counts.chunks}`,
    `<b>الحجم المخزن:</b> ${st.counts.storedBytesMb} MB`,
    `<b>فاشلين:</b> ${st.counts.failed}`,
    `<b>الديسك الحر:</b> ${st.diskFreeGb} GB`,
    st.transfers.length ? `\n<b>⏳ نقل نشيط:</b> ${esc(st.transfers[0].ref)} — ${st.transfers[0].kindOp} ${st.transfers[0].percent}% (${st.transfers[0].chunksDone}/${st.transfers[0].chunksTotal})` : "",
  ];
  return lines.filter(Boolean).join("\n");
}

async function storageText(): Promise<string> {
  const cfg = await tcseConfig();
  const st = await tcseStatusSnapshot();
  return [
    "<b>📦 تخزين تيليجرام (TCSE)</b>",
    "",
    `الحالة: <b>${cfg.enabled ? "🟢 شاغل" : "🔴 طافي"}</b>`,
    `حجم الجزء: ${st.chunkSizeMb} MB`,
    `حيد المحلي بعد الرفع: ${cfg.deleteLocalAfterUpload ? "✅" : "❌"}`,
    `مدة الاحتفاظ: ${cfg.retentionDays > 0 ? `${cfg.retentionDays} يوم` : "للأبد"}`,
    "",
    `كليبات كاملة: ${st.counts.storedClips} · أجزاء: ${st.counts.chunks} · ${st.counts.storedBytesMb} MB`,
  ].join("\n");
}

function storageMenu(enabled: boolean) {
  return { inline_keyboard: [
    [{ text: enabled ? "🔴 طفي التخزين" : "🟢 شعل التخزين", callback_data: "cb:toggle" }],
    [
      { text: "⬆️ ارفع كليب دابا", callback_data: "cb:upload" },
      { text: "🔁 عاود الفاشلين", callback_data: "cb:retry" },
    ],
    [
      { text: "🧪 اختبار", callback_data: "cb:test" },
      { text: "⬅️ القائمة", callback_data: "cb:menu" },
    ],
  ] };
}

async function clipsListText(): Promise<string> {
  const rows = await db.telegramClip.findMany({ orderBy: { updatedAt: "desc" }, take: 8 });
  if (rows.length === 0) return "📦 مازال ماكاينش كليبات مخزنة فتيليجرام.";
  const lines = ["<b>🎬 آخر الكليبات المخزنة</b>", ""];
  const kb: { text: string; callback_data: string }[][] = [];
  for (const r of rows) {
    const icon = r.status === "stored" ? "✅" : r.status === "failed" ? "❌" : "⏳";
    lines.push(`${icon} <b>[${esc(r.clipKind)}]</b> ${esc(r.originalFilename)} — ${(r.sizeBytes / 1024 / 1024).toFixed(1)}MB · ${r.uploadedChunks}/${r.totalChunks}`);
    kb.push([{ text: `📥 استرجاع ${esc(r.clipKind)}:${esc(r.originalFilename.slice(0, 18))}`, callback_data: `cb:restore:${r.clipKind}:${r.clipId}` }]);
  }
  await setMenuCache(kb);
  return lines.join("\n");
}

// callback payloads are limited to 64 bytes → keep a short-lived cache of keyboards
const globalForMenu = globalThis as unknown as { __tcseMenuKb?: { text: string; callback_data: string }[][] };
function setMenuCache(kb: { text: string; callback_data: string }[][]): void {
  globalForMenu.__tcseMenuKb = kb;
}
function getMenuCache(): { text: string; callback_data: string }[][] | undefined {
  return globalForMenu.__tcseMenuKb;
}

// ── handlers ─────────────────────────────────────────────────────────────────

async function handleCallback(token: string, chatId: number, data: string): Promise<void> {
  const cfg = await tcseConfig();
  if (data.startsWith("cb:restore:")) {
    const [, , kind, clipId] = data.split(":");
    await tgSendMessage(token, String(chatId), `⏳ كنرجع ${esc(kind)}:${esc(clipId.slice(0, 8))}… من تيليجرام (تحقق SHA-256)…`);
    const res = await restoreClipFromTelegram(kind as TcseKind, clipId);
    await tgSendMessage(token, String(chatId), res.ok && res.path
      ? `✅ رجع الفيديو كامل:\n<code>${esc(res.path)}</code>\nSHA-256 متطابق مع الأصلي ✅`
      : `❌ فشل الاسترجاع: ${esc(res.error ?? res.skipped ?? "")}`);
    return;
  }
  switch (data) {
    case "cb:menu": {
      await tgSendMessage(token, String(chatId), "<b>🤖 GTA Edit Studio — القائمة</b>\n\nاختار:", MAIN_MENU);
      return;
    }
    case "cb:status": {
      await tgSendMessage(token, String(chatId), await statusText(), MAIN_MENU);
      return;
    }
    case "cb:storage": {
      await tgSendMessage(token, String(chatId), await storageText(), storageMenu(cfg.enabled));
      return;
    }
    case "cb:toggle": {
      const next = !cfg.enabled;
      await saveSettings({ tgStorageEnabled: next });
      await tgSendMessage(token, String(chatId),
        next
          ? "🟢 <b>تيليجرام سحابي تشرّك.</b>\nمن دابا كليبات جديدة غادي تتقطع لأجزاء وترفع لتيليجرام (والأصل المحلي يتحيد بعد التحقق)."
          : "🔴 <b>تيليجرام سحابي تطفاى.</b>\nالسيرفر رجع للوضع العادي بالضبط كيما كان قبل.",
        storageMenu(next));
      return;
    }
    case "cb:clips": {
      const kb = getMenuCache();
      await tgSendMessage(token, String(chatId), await clipsListText(), kb ? { inline_keyboard: kb } : MAIN_MENU);
      return;
    }
    case "cb:retry": {
      await tgSendMessage(token, String(chatId), "🔁 كنعاود الفاشلين…");
      const res = await retryFailedTransfers();
      await tgSendMessage(token, String(chatId), `النتيجة: نجح ${res.ok} · فشل ${res.failed} من ${res.attempted}.`);
      return;
    }
    case "cb:test": {
      await tgSendMessage(token, String(chatId), "🧪 كنجرب رفع + جلب + SHA-256…");
      const res = await tcseRoundTripTest();
      const lines = res.steps.map((s) => `${s.ok ? "✅" : "❌"} <b>${esc(s.name)}</b> ${esc(s.detail)}${s.ms ? ` (${s.ms}ms)` : ""}`);
      await tgSendMessage(token, String(chatId), lines.join("\n") || "الاختبار ما نجحش");
      return;
    }
    case "cb:upload": {
      // pick the newest approved-but-unpublished main clip with a local file
      const candidate = await db.clip.findFirst({
        where: { status: "approved", youtubeId: null },
        orderBy: { score: "desc" },
      });
      if (!candidate) { await tgSendMessage(token, String(chatId), "ماكاينش كليب approved واجد للرفع."); return; }
      await tgSendMessage(token, String(chatId), `⬆️ كنرفع <b>${esc(candidate.title || candidate.id)}</b> لتيليجرام…`);
      const res = await uploadClipToTelegram("main", candidate.id);
      await tgSendMessage(token, String(chatId), res.ok
        ? `✅ ترفع: ${res.chunks} أجزاء · ${((res.bytes ?? 0) / 1024 / 1024).toFixed(1)}MB${res.skipped === "already-stored" ? " (كان مخزن قبل)" : ""}`
        : `❌ فشل الرفع: ${esc(res.error ?? res.skipped ?? "")}`);
      return;
    }
    case "cb:ai": {
      await tgSendMessage(token, String(chatId), "🤖 كتب الأمر ديالك مباشرة فالمحادثة (أي نص) و AI غادي يجاوبك. مثال:\n<code>اقترح 3 عناوين لشورت فيه مطاردة شرطة</code>");
      return;
    }
    default:
      await tgSendMessage(token, String(chatId), "زر غير معروف — دوز ⬅️ القائمة.", MAIN_MENU);
  }
}

async function handleUpdate(token: string, upd: TgUpdate, adminChatId: string): Promise<{ newAdmin?: string }> {
  if (upd.callback_query) {
    const cq = upd.callback_query;
    const chatId = cq.message?.chat.id;
    if (!chatId || !cq.data) return {};
    if (String(chatId) !== adminChatId) {
      await tgAnswerCallback(token, cq.id, "⛔ هاد البوت للمدير فقط");
      return {};
    }
    await tgAnswerCallback(token, cq.id);
    await handleCallback(token, chatId, cq.data).catch((e) => void tgSendMessage(token, String(chatId), `❌ ${esc((e as Error).message)}`));
    return {};
  }
  const msg = upd.message;
  if (!msg?.chat || !msg.text) return {};
  const chatId = String(msg.chat.id);
  const text = msg.text.trim();

  // admin pairing: first /start claims the bot
  if (!adminChatId && (text === "/start" || text === "/menu")) {
    await saveSettings({ tgAdminChatId: chatId });
    state().adminPaired = true;
    await tgSendMessage(token, chatId,
      "✅ <b>ربطت مع الاستوديو!</b>\nهاد المحادثة ولا هي محادثة المدير.\n\n" +
      "<b>🤖 GTA Edit Studio</b>\nاختار من القائمة، ولا صيفط أي نص باش AI يجاوبك:",
      MAIN_MENU);
    return { newAdmin: chatId };
  }
  if (chatId !== adminChatId) {
    await tgSendMessage(token, chatId, "⛔ هاد البوت خاصو يرتبط بالمدير أولاً. صيفط /start (المدير هو أول واحد يربط).");
    return {};
  }

  if (text === "/start" || text === "/menu" || text === "/help") {
    await tgSendMessage(token, chatId,
      "<b>🤖 GTA Edit Studio — الأوامر</b>\n\n" +
      "/status — الحالة الكاملة\n/clips — الكليبات المخزنة\n/storage — لوحة تيليجرام\n" +
      "/retry — عاود الفاشلين\n/test — اختبار رفع/جلب\n" +
      "أي نص آخر → AI (GLM) يجاوبك مباشرة",
      MAIN_MENU);
    return {};
  }
  if (text === "/status") { await tgSendMessage(token, chatId, await statusText(), MAIN_MENU); return {}; }
  if (text === "/clips") { await tgSendMessage(token, chatId, await clipsListText()); return {}; }
  if (text === "/storage") { await tgSendMessage(token, chatId, await storageText(), storageMenu((await tcseConfig()).enabled)); return {}; }
  if (text === "/retry") {
    const res = await retryFailedTransfers();
    await tgSendMessage(token, chatId, `🔁 النتيجة: نجح ${res.ok} · فشل ${res.failed} من ${res.attempted}.`);
    return {};
  }
  if (text === "/test") {
    const res = await tcseRoundTripTest();
    const lines = res.steps.map((s) => `${s.ok ? "✅" : "❌"} <b>${esc(s.name)}</b> ${esc(s.detail)}`);
    await tgSendMessage(token, chatId, lines.join("\n"));
    return {};
  }

  // free text → AI command (GLM) — AI commands from Telegram 🤖
  const thinking = await tgSendMessage(token, chatId, "🤖 كنفكر…");
  try {
    const settings = await getSettings();
    const answer = await glmChat(text, settings);
    await tgSendMessage(token, chatId, answer ? esc(answer) : "❌ AI ماشي واجد دابا (شوف aiEnabled فالإعدادات).");
    void thinking;
  } catch (e) {
    await tgSendMessage(token, chatId, `❌ ${esc((e as Error).message)}`);
  }
  return {};
}

// ── polling loop ─────────────────────────────────────────────────────────────

/** Arm the long-polling loop (safe to call multiple times — one loop only). */
export function startTcseControlBot(): void {
  const s = state();
  if (s.running) return;
  s.gen++;
  const myGen = s.gen;
  s.running = true;
  console.log("[tcse-bot] control bot loop armed");
  void loop(myGen);
}

export function stopTcseControlBot(): void {
  const s = state();
  s.gen++;       // current loop sees a stale gen and exits
  s.running = false;
  console.log("[tcse-bot] control bot loop stopped");
}

async function loop(myGen: number): Promise<void> {
  let consecutiveErrors = 0;
  while (state().running && state().gen === myGen) {
    try {
      const settings = await getSettings();
      const token = settings.tgControlBotToken?.trim();
      if (!token) { state().running = false; state().lastError = "TELEGRAM_CONTROL_BOT_TOKEN ناقص"; return; }
      if (!state().botUsername) {
        try { const me = await tgGetMe(token); state().botUsername = me.username; } catch { /* retried below */ }
      }
      const offset = await getOffset();
      const updates = await tgGetUpdates(token, offset, 25) as TgUpdate[];
      state().lastPollAt = Date.now();
      state().lastError = undefined;
      consecutiveErrors = 0;
      let admin = settings.tgAdminChatId?.trim() ?? "";
      for (const upd of updates) {
        await setOffset(upd.update_id + 1);
        try {
          const res = await handleUpdate(token, upd, admin);
          if (res.newAdmin) admin = res.newAdmin;
        } catch (e) {
          console.error("[tcse-bot] handler error:", e);
        }
      }
      state().adminPaired = Boolean(admin);
    } catch (err) {
      consecutiveErrors++;
      state().lastError = (err as Error).message?.slice(0, 200);
      console.error(`[tcse-bot] poll error (x${consecutiveErrors}):`, state().lastError);
      await new Promise((r) => setTimeout(r, Math.min(3000 * consecutiveErrors, 30_000)));
    }
  }
}

/**
 * Boot-time hook: recover interrupted transfers + arm the loop when the
 * control token exists. Called from instrumentation.ts.
 */
export async function tcseBoot(): Promise<void> {
  try {
    const settings = await getSettings();
    if (settings.tgControlBotToken?.trim()) {
      startTcseControlBot();
    }
  } catch (e) {
    console.error("[tcse-boot] settings read failed:", e);
  }
  void recoverInterrupted().then((r) => {
    if (r.resetUploads || r.cleanedRestores) console.log(`[tcse-boot] recovery: ${r.resetUploads} uploads reset, ${r.cleanedRestores} restores cleaned`);
  }).catch(() => undefined);
  // idle maintenance: retention + restored-file cleanup every 30 min
  void (async () => {
    for (;;) {
      await new Promise((r) => setTimeout(r, 30 * 60_000));
      try {
        const { applyTcseRetention } = await import("./engine");
        await applyTcseRetention();
        await recoverInterrupted();
      } catch { /* keep ticking */ }
    }
  })();
}
