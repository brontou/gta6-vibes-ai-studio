import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { hunterTick, runHuntCycle, searchCandidates, ensureYtDlp } from "@/lib/hunter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 🎯 Auto-Hunter API (القنّاص الذكي).
 *
 *  GET  /api/hunter
 *    → hunter settings subset + last runs + live status of the active cycle
 *
 *  POST /api/hunter
 *    { action: "hunt-now" }     → start a full cycle right now (busy-guarded)
 *    { action: "tick" }         → one manual background tick (finalize/start)
 *    { action: "preview" }      → search only: see ranked candidates, no download
 */
const HUNTER_KEYS = [
  "hunterEnabled", "hunterKeywords", "hunterMinViews", "hunterIntervalMin",
  "hunterDownloadMinutes", "hunterMaxShorts", "hunterAutoPublish", "hunterAudience",
  "hunterKickChannels",
] as const;

function pickHunter(s: Record<string, unknown>) {
  return Object.fromEntries(HUNTER_KEYS.map((k) => [k, s[k]]));
}

export async function GET() {
  const settings = await getSettings();
  const runs = await db.huntRun.findMany({ orderBy: { createdAt: "desc" }, take: 12 });
  const active = runs.find((r) => r.status === "running" || r.status === "processing") ?? null;
  let activeVideo: { status: string; jobStage: string; jobProgress: number; jobMessage: string } | null = null;
  if (active?.videoId) {
    const v = await db.video.findUnique({
      where: { id: active.videoId },
      include: { jobs: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    if (v) {
      const job = v.jobs[0];
      activeVideo = {
        status: v.status,
        jobStage: job?.stage ?? "",
        jobProgress: job?.progress ?? 0,
        jobMessage: job?.message ?? "",
      };
    }
  }
  return NextResponse.json({
    settings: pickHunter(settings as unknown as Record<string, unknown>),
    runs,
    active,
    activeVideo,
    ytDlp: await ensureYtDlp(),
  });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { action?: string };
  try {
    const settings = await getSettings();
    switch (body.action) {
      case "preview": {
        const res = await searchCandidates(settings);
        return NextResponse.json(res);
      }
      case "hunt-now": {
        const busy = await db.huntRun.findFirst({
          where: { status: { in: ["running", "processing"] } },
        });
        if (busy) return NextResponse.json({ error: "كاينة دورة خدامة دابا — تسناها تكمل" }, { status: 409 });
        const run = await runHuntCycle(settings);
        return NextResponse.json({ run });
      }
      case "tick": {
        const res = await hunterTick();
        return NextResponse.json(res);
      }
      default:
        return NextResponse.json({ error: "action غير معروف" }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
