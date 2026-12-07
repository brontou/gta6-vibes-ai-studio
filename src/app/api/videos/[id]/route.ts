import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { pipelineBusy, startPipeline } from "@/lib/pipeline";
import fs from "fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const video = await db.video.findUnique({
    where: { id },
    include: {
      candidates: { orderBy: { finalScore: "desc" } },
      clips: { orderBy: { score: "desc" } },
      jobs: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!video) return NextResponse.json({ error: "Video not found" }, { status: 404 });
  return NextResponse.json({ video });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const video = await db.video.findUnique({ where: { id } });
  if (!video) return NextResponse.json({ error: "Video not found" }, { status: 404 });
  if (pipelineBusy()) {
    return NextResponse.json({ error: "Pipeline busy — wait for the current job to finish" }, { status: 409 });
  }
  // Safe file handling: only delete files inside our storage root
  const storageRoot = fs.realpathSync(process.cwd() + "/storage");
  try {
    const real = fs.realpathSync(video.path);
    if (real.startsWith(storageRoot)) fs.unlinkSync(real);
  } catch { /* already gone */ }
  await db.video.delete({ where: { id } }); // cascades to jobs/candidates/clips
  return NextResponse.json({ ok: true });
}

export async function POST(_req: Request, ctx: Ctx) {
  // Start processing (resume: re-running replaces previous candidates/clips)
  const { id } = await ctx.params;
  const video = await db.video.findUnique({ where: { id } });
  if (!video) return NextResponse.json({ error: "Video not found" }, { status: 404 });
  if (pipelineBusy()) {
    return NextResponse.json({ error: "Pipeline busy — one video is being processed" }, { status: 409 });
  }
  const job = await db.job.create({
    data: { videoId: id, status: "running", stage: "queued", message: "Queued" },
  });
  await db.video.update({ where: { id }, data: { status: "processing" } });
  startPipeline(id, job.id);
  return NextResponse.json({ jobId: job.id }, { status: 202 });
}
