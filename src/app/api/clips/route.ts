import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status");
  const clips = await db.clip.findMany({
    where: status ? { status } : undefined,
    orderBy: { score: "desc" },
    include: { video: { select: { id: true, filename: true } } },
  });
  return NextResponse.json({ clips });
}
