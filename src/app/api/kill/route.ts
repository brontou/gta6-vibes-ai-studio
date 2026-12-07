import { NextResponse } from "next/server";
import { getKillStatus, killAllBackground } from "@/lib/kill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET → what is running right now (kill-switch status panel). */
export async function GET() {
  try {
    const status = await getKillStatus();
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

/** POST → ☠️ kill everything: processes, jobs, videos, hunter cycles. */
export async function POST() {
  try {
    const report = await killAllBackground();
    return NextResponse.json(report);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
