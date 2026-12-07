import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { pipelineBusy } from "@/lib/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const [videoCount, clipCount, approved, rejected, pending, allVideos] = await Promise.all([
    db.video.count(),
    db.clip.count(),
    db.clip.count({ where: { status: "approved" } }),
    db.clip.count({ where: { status: "rejected" } }),
    db.clip.count({ where: { status: "pending" } }),
    db.video.findMany({ select: { durationSec: true, sizeMb: true, status: true } }),
  ]);
  const totalMinutes = Math.round(allVideos.reduce((a, v) => a + v.durationSec, 0) / 60);
  const totalGb = Math.round(allVideos.reduce((a, v) => a + v.sizeMb, 0) / 1024 * 10) / 10;
  const avgScoreRows = await db.clip.aggregate({ _avg: { score: true } });
  return NextResponse.json({
    stats: {
      videoCount,
      clipCount,
      approved,
      rejected,
      pending,
      totalMinutes,
      totalGb,
      avgScore: Math.round((avgScoreRows._avg.score ?? 0) * 10) / 10,
      pipelineBusy: pipelineBusy(),
      failed: allVideos.filter((v) => v.status === "failed").length,
      processing: allVideos.filter((v) => v.status === "processing").length,
    },
  });
}
