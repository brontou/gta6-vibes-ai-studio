import { NextResponse } from "next/server";
import { getSettings, saveSettings, type StudioSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SECRET_FIELDS = [
  "storageAccessKey", "storageSecretKey",
  "tgStorageBotToken", "tgControlBotToken",
] as const;
const MASK = "\u2022\u2022\u2022\u2022"; // ••••

function maskSecret(value: string): string {
  return value ? MASK + value.slice(-4) : "";
}

/** GET — secrets are NEVER returned raw; only a ••••last4 mask for the UI. */
export async function GET() {
  const settings = await getSettings();
  for (const f of SECRET_FIELDS) {
    settings[f] = maskSecret(settings[f]);
  }
  return NextResponse.json({ settings });
}

/** PUT — masked or empty secret values are ignored (keeps the stored secret). */
export async function PUT(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Partial<StudioSettings> & Record<string, unknown>;
  for (const f of SECRET_FIELDS) {
    const v = body[f];
    if (typeof v === "string" && (!v.trim() || v.startsWith(MASK))) {
      delete body[f];
    }
  }
  const saved = await saveSettings(body);
  for (const f of SECRET_FIELDS) {
    saved[f] = maskSecret(saved[f]);
  }
  return NextResponse.json({ settings: saved });
}
