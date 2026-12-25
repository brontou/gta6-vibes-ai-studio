import { NextResponse } from "next/server";
import { exec } from "child_process";
import { promisify } from "util";
import { getSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 🌐 BROWS — browser-use powered content hunt.
 *  POST { action: "hunt", query? }        → real-browser search (Kick + YouTube) for GTA VI content
 *  POST { action: "import", url }         → import a found VOD into the WILD pipeline (GTA gates enforced)
 *  GET                                    → last hunt result + busy flag
 */
const execAsync = promisify(exec);
const PYTHON = "/home/z/.venv/bin/python3";
const SCRIPT = "/home/z/my-project/scripts/brows_hunt.py";
const MARKER = "===BROWS_JSON===";

const g = globalThis as unknown as {
  __browsBusy?: boolean;
  __browsLast?: { at: string; query: string; result: unknown } | null;
};

interface BrowsHunt {
  kick_channels?: {
    channel: string; kickUrl: string; vodsUrl: string; cardText: string;
    gta6: boolean; mixed: boolean;
  }[];
  kick_vods?: { channel: string; url: string; title: string }[];
  youtube?: { url: string; title: string }[];
  kick_error?: string; category_error?: string; youtube_error?: string;
}

export async function GET() {
  return NextResponse.json({ busy: !!g.__browsBusy, last: g.__browsLast ?? null });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { action?: string; query?: string; url?: string };
  const settings = await getSettings();

  if (body.action === "hunt") {
    if (g.__browsBusy) return NextResponse.json({ error: "Brows خدام دابا — تسنى شوية" }, { status: 409 });
    const query = (body.query || settings.browsQuery || "gta 6").replace(/["'\\\n]/g, "").slice(0, 60);
    g.__browsBusy = true;
    try {
      const { stdout } = await execAsync(
        `${PYTHON} ${SCRIPT} "${query}" 14 8`,
        { timeout: 280_000, maxBuffer: 12 * 1024 * 1024, env: { ...process.env, PATH: `/home/z/.venv/bin:${process.env.PATH}` } },
      );
      const idx = stdout.indexOf(MARKER);
      if (idx === -1) throw new Error("Brows ما رجعتش نتيجة");
      const result = JSON.parse(stdout.slice(idx + MARKER.length).trim()) as BrowsHunt;
      g.__browsLast = { at: new Date().toISOString(), query, result };
      return NextResponse.json({ ok: true, ...g.__browsLast });
    } catch (err) {
      return NextResponse.json({ error: `Brows hunt فشل: ${(err as Error).message.slice(0, 180)}` }, { status: 500 });
    } finally {
      g.__browsBusy = false;
    }
  }

  if (body.action === "import") {
    const url = String(body.url || "");
    if (!/^https:\/\/(www\.youtube\.com\/watch|kick\.com\/[^/]+\/videos\/|www\.kick\.com\/)/.test(url)) {
      return NextResponse.json({ error: "URL ماشي مدعوم (غير Kick VOD أو YouTube)" }, { status: 400 });
    }
    try {
      const maxMinutes = Math.min(Number(settings.hunterDownloadMinutes) || 25, 30);
      const r = await fetch(`${process.env.APP_BASE_URL || "http://localhost:3000"}/api/youtube/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, wild: true, maxMinutes, startMinutes: 0 }),
      });
      const d = (await r.json().catch(() => ({}))) as { videoId?: string; error?: string };
      if (!r.ok) throw new Error(String(d.error ?? "import failed"));
      return NextResponse.json({ ok: true, videoId: d.videoId, message: "تحمّل وتحلل — الجدولة من بعد تحقق GTA" });
    } catch (err) {
      return NextResponse.json({ error: `استيراد فشل: ${(err as Error).message.slice(0, 180)}` }, { status: 500 });
    }
  }

  return NextResponse.json({ error: "action غير معروف" }, { status: 400 });
}
