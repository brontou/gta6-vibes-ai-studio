import { NextResponse } from "next/server";
import { sysStats, termLines, runCommand } from "@/lib/term";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET → live feed (last 150 lines) + system stats. */
export async function GET() {
  try {
    const [stats, lines] = await Promise.all([sysStats(), termLines(150)]);
    return NextResponse.json({ lines, stats });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

/** POST { cmd: "/help" } → run a server command, returns output lines. */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { cmd?: string };
    if (!body.cmd) return NextResponse.json({ error: "كتب أمر — جرب /help" }, { status: 400 });
    const out = await runCommand(body.cmd);
    const [stats, lines] = await Promise.all([sysStats(), termLines(150)]);
    return NextResponse.json({ out, lines, stats });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
