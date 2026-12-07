import { NextResponse } from "next/server";
import { getSettings } from "@/lib/settings";
import { ytChannel, ytConnected } from "@/lib/youtubePublish";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Test the YouTube connection — returns the channel bound to the stored credentials. */
export async function GET() {
  try {
    const settings = await getSettings();
    if (!ytConnected(settings)) {
      return NextResponse.json({ connected: false });
    }
    const channel = await ytChannel(settings);
    return NextResponse.json({ connected: true, channel });
  } catch (err) {
    return NextResponse.json({ connected: false, error: (err as Error).message }, { status: 400 });
  }
}
