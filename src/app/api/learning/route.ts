import { NextResponse } from "next/server";
import { getLearningState, researchTopic, addManualNote, deleteNote, digestSkillFile } from "@/lib/learning";
import { reaStatus } from "@/lib/rea";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

export async function GET() {
  try {
    const state = getLearningState();
    let rea = { cliAvailable: false, chromiumPath: undefined as string | undefined, version: undefined as string | undefined };
    try {
      const s = await reaStatus();
      rea = { cliAvailable: s.cliAvailable, chromiumPath: s.chromiumPath, version: s.version };
    } catch {
      /* rea optional for state read */
    }
    return NextResponse.json({ ok: true, state, rea });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    /* empty body ok */
  }
  const action = String(body.action ?? "");

  try {
    switch (action) {
      case "research": {
        const topic = String(body.topic ?? "hooks-titles");
        const query = body.query ? String(body.query) : undefined;
        const sources = body.sources ? Number(body.sources) : 3;
        const result = await researchTopic(topic, { query, sources });
        return NextResponse.json({ ok: true, result });
      }
      case "research-all": {
        // full curriculum sweep: one session per topic that still has no notes
        const state = getLearningState();
        const empty = state.topics.filter((t) => t.noteCount === 0).map((t) => t.key);
        const done: unknown[] = [];
        for (const key of empty) {
          const r = await researchTopic(key, { sources: 2 });
          done.push(r);
        }
        return NextResponse.json({ ok: true, researched: empty.length, results: done });
      }
      case "digest": {
        const out = digestSkillFile();
        return NextResponse.json({ ok: true, skill: out });
      }
      case "note": {
        const lesson = String(body.lesson ?? "").trim();
        if (!lesson) return NextResponse.json({ ok: false, error: "lesson required" }, { status: 400 });
        const note = addManualNote({
          topic: String(body.topic ?? "mindset"),
          lesson,
          howToApply: body.howToApply ? String(body.howToApply) : undefined,
          url: body.url ? String(body.url) : undefined,
          quality: body.quality ? Number(body.quality) : 4,
        });
        return NextResponse.json({ ok: true, note });
      }
      case "delete-note": {
        const changed = deleteNote(String(body.id ?? ""));
        return NextResponse.json({ ok: changed });
      }
      default:
        return NextResponse.json({ ok: false, error: `unknown action: ${action}` }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}
