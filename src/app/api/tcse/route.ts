import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings, saveSettings } from "@/lib/settings";
import {
  tcseStatusSnapshot, tcseConfig, uploadClipToTelegram, restoreClipFromTelegram,
  retryFailedTransfers, tcseRoundTripTest, recoverInterrupted, applyTcseRetention,
  afterPublishCleanup, deleteStoredClipLocal, purgeStoredClip, type TcseKind,
} from "@/lib/tcse/engine";
import { tgGetUpdates } from "@/lib/tcse/telegram";
import { startTcseControlBot, stopTcseControlBot, controlBotState } from "@/lib/tcse/bot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MASK = "••••";

function maskToken(v: string): string {
  return v ? MASK + v.slice(-4) : "";
}

/** GET — full dashboard snapshot (status, connection, clips history, logs). */
export async function GET() {
  const status = await tcseStatusSnapshot();
  const clips = await db.telegramClip.findMany({
    orderBy: { updatedAt: "desc" },
    take: 60,
    include: { chunks: { orderBy: { index: "asc" } } },
  });
  const settings = await getSettings();
  return NextResponse.json({
    status,
    clips: clips.map((c) => ({
      id: c.id,
      kind: c.clipKind,
      clipId: c.clipId,
      filename: c.originalFilename,
      sizeMb: Math.round(c.sizeBytes / 1024 / 1024 * 10) / 10,
      sha256: c.sha256,
      totalChunks: c.totalChunks,
      uploadedChunks: c.uploadedChunks,
      status: c.status,
      error: c.error,
      localDeleted: c.localDeleted,
      restoredPath: c.restoredPath,
      uploadedAt: c.uploadedAt,
      createdAt: c.createdAt,
      chunks: c.chunks.map((ch) => ({
        index: ch.index, status: ch.status, sizeBytes: ch.sizeBytes,
        sha256: ch.sha256.slice(0, 12), attempts: ch.attempts, error: ch.error,
      })),
    })),
    settings: {
      tgStorageEnabled: settings.tgStorageEnabled,
      tgStorageBotToken: maskToken(settings.tgStorageBotToken),
      tgControlBotToken: maskToken(settings.tgControlBotToken),
      tgChatId: settings.tgChatId,
      tgAdminChatId: settings.tgAdminChatId,
      tgChunkSizeMb: settings.tgChunkSizeMb,
      tgDeleteLocalAfterUpload: settings.tgDeleteLocalAfterUpload,
      tgRetentionDays: settings.tgRetentionDays,
    },
    bot: controlBotState(),
  });
}

/** PATCH — persist configuration (tokens masked like other secrets). */
export async function PATCH(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  if (typeof body.tgStorageBotToken === "string" && body.tgStorageBotToken.trim() && !body.tgStorageBotToken.startsWith(MASK)) {
    patch.tgStorageBotToken = body.tgStorageBotToken.trim();
  }
  if (typeof body.tgControlBotToken === "string" && body.tgControlBotToken.trim() && !body.tgControlBotToken.startsWith(MASK)) {
    patch.tgControlBotToken = body.tgControlBotToken.trim();
  }
  if (typeof body.tgChatId === "string") patch.tgChatId = body.tgChatId.trim();
  if (typeof body.tgChunkSizeMb === "number") patch.tgChunkSizeMb = Math.max(1, Math.min(body.tgChunkSizeMb, 19));
  if (typeof body.tgDeleteLocalAfterUpload === "boolean") patch.tgDeleteLocalAfterUpload = body.tgDeleteLocalAfterUpload;
  if (typeof body.tgRetentionDays === "number") patch.tgRetentionDays = Math.max(0, Math.min(body.tgRetentionDays, 3650));
  const saved = await saveSettings(patch);
  return NextResponse.json({ ok: true, settings: {
    tgChunkSizeMb: saved.tgChunkSizeMb,
    tgDeleteLocalAfterUpload: saved.tgDeleteLocalAfterUpload,
    tgRetentionDays: saved.tgRetentionDays,
    tgStorageBotToken: maskToken(saved.tgStorageBotToken),
    tgControlBotToken: maskToken(saved.tgControlBotToken),
    tgChatId: saved.tgChatId,
  } });
}

/** POST — actions (toggle / pair / upload / restore / retry / test …). */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    action?: string; enabled?: boolean; kind?: string; clipId?: string;
  };
  const kind = (body.kind ?? "main") as TcseKind;

  switch (body.action) {
    /* ── ON/OFF toggle (persisted across restarts in the settings DB) ── */
    case "toggle": {
      const enabled = Boolean(body.enabled);
      if (enabled) {
        const cfg = await tcseConfig();
        if (!cfg.token) return NextResponse.json({ error: "ماقدرناش نشعلو: TELEGRAM_BOT_TOKEN ناقص" }, { status: 400 });
        if (!cfg.chatId) return NextResponse.json({ error: "ماقدرناش نشعلو: صيفط /start لبوت التخزين ثم دوز «رصد المحادثة»" }, { status: 400 });
      }
      await saveSettings({ tgStorageEnabled: enabled });
      return NextResponse.json({ ok: true, enabled });
    }

    /* ── pairing: detect the chat the user just /start-ed (storage bot) ── */
    case "pair": {
      const cfg = await tcseConfig();
      if (!cfg.token) return NextResponse.json({ error: "TELEGRAM_BOT_TOKEN ناقص" }, { status: 400 });
      try {
        const updates = (await tgGetUpdates(cfg.token, 0, 0)) as { message?: { chat?: { id: number; type?: string; title?: string; first_name?: string } } }[];
        const chats = new Map<number, { id: number; type?: string; title?: string; first_name?: string }>();
        for (const u of updates) {
          if (u.message?.chat && (u.message.chat.type === "private" || u.message.chat.type === "group" || u.message.chat.type === "supergroup" || u.message.chat.type === "channel")) {
            chats.set(u.message.chat.id, u.message.chat);
          }
        }
        if (chats.size === 0) {
          return NextResponse.json({ error: "لقيت حتى محادثة — صيفط /start لبوت التخزين فتيليجرام أولاً، من بعد عاود هاد الزر" }, { status: 404 });
        }
        const chat = [...chats.values()].sort((a, b) => b.id - a.id)[0];
        await saveSettings({ tgChatId: String(chat.id) });
        return NextResponse.json({ ok: true, chatId: chat.id, type: chat.type, name: chat.title ?? chat.first_name ?? "" });
      } catch (err) {
        return NextResponse.json({ error: (err as Error).message }, { status: 500 });
      }
    }

    /* ── round-trip self test (upload → download → SHA-256 → delete) ── */
    case "test": {
      const res = await tcseRoundTripTest();
      return NextResponse.json(res);
    }

    /* ── upload one clip now ── */
    case "upload": {
      if (!body.clipId) return NextResponse.json({ error: "clipId ناقص" }, { status: 400 });
      const res = await uploadClipToTelegram(kind, body.clipId);
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    /* ── restore one clip now (full verification) ── */
    case "restore": {
      if (!body.clipId) return NextResponse.json({ error: "clipId ناقص" }, { status: 400 });
      const res = await restoreClipFromTelegram(kind, body.clipId);
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    /* ── delete the restored temp copy after a successful publish ── */
    case "cleanup": {
      if (!body.clipId) return NextResponse.json({ error: "clipId ناقص" }, { status: 400 });
      await afterPublishCleanup(kind, body.clipId);
      return NextResponse.json({ ok: true });
    }

    /* ── free disk: delete the local original of a fully-stored clip ── */
    case "delete-local": {
      if (!body.clipId) return NextResponse.json({ error: "clipId ناقص" }, { status: 400 });
      const res = await deleteStoredClipLocal(kind, body.clipId);
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    /* ── purge remote + DB ── */
    case "purge": {
      if (!body.clipId) return NextResponse.json({ error: "clipId ناقص" }, { status: 400 });
      const res = await purgeStoredClip(kind, body.clipId);
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    /* ── retry all failed transfers (resume, no duplicate uploads) ── */
    case "retry": {
      const res = await retryFailedTransfers();
      return NextResponse.json({ attempted: res.attempted, ok: res.ok > 0 || res.attempted === 0, succeeded: res.ok, failed: res.failed });
    }

    /* ── retention / recovery / bot loop control ── */
    case "prune": {
      const res = await applyTcseRetention();
      return NextResponse.json({ ok: true, ...res });
    }
    case "recover": {
      const res = await recoverInterrupted();
      return NextResponse.json({ ok: true, ...res });
    }
    case "bot-start": {
      const settings = await getSettings();
      if (!settings.tgControlBotToken?.trim()) return NextResponse.json({ error: "TELEGRAM_CONTROL_BOT_TOKEN ناقص" }, { status: 400 });
      startTcseControlBot();
      return NextResponse.json({ ok: true, bot: controlBotState() });
    }
    case "bot-stop": {
      stopTcseControlBot();
      return NextResponse.json({ ok: true, bot: controlBotState() });
    }

    default:
      return NextResponse.json({ error: "action غير معروف" }, { status: 400 });
  }
}
