import { NextResponse } from "next/server";
import { storageConfigured, listStorageObjects, deleteStorageObject, headStorageObject } from "@/lib/storage";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: real object listing (paginated internally, merged with DB sync state). */
export async function GET() {
  if (!(await storageConfigured())) return NextResponse.json({ error: "External storage not configured" }, { status: 400 });
  const result = await listStorageObjects();
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 502 });
  const videos = await db.video.findMany({ select: { id: true, storageKey: true } });
  const keyToVideo = new Map(videos.filter((v) => v.storageKey).map((v) => [v.storageKey!, v.id]));
  return NextResponse.json({
    objects: result.objects.map((o) => ({ ...o, videoId: keyToVideo.get(o.key) ?? null })),
    totalMb: result.totalMb,
  });
}

/** DELETE ?key=... : delete a real object from the bucket and sync the DB. */
export async function DELETE(request: Request) {
  const key = new URL(request.url).searchParams.get("key");
  if (!key) return NextResponse.json({ error: "Missing key" }, { status: 400 });
  if (!(await storageConfigured())) return NextResponse.json({ error: "External storage not configured" }, { status: 400 });

  const result = await deleteStorageObject(key);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 502 });

  const video = await db.video.findFirst({ where: { storageKey: key } });
  if (video) {
    await db.video.update({
      where: { id: video.id },
      data: { storageKey: null, storageStatus: "none", storageUploadedAt: null, storageError: "Object deleted manually from the dashboard" },
    });
  }
  return NextResponse.json({ ok: true, key });
}

/** HEAD ?key=... : existence + metadata check (size + last modified). */
export async function HEAD(request: Request) {
  const key = new URL(request.url).searchParams.get("key");
  if (!key || !(await storageConfigured())) return new Response(null, { status: 400 });
  const meta = await headStorageObject(key);
  return new Response(null, {
    status: meta.ok ? 200 : 404,
    headers: { "x-storage-size": String(meta.sizeBytes ?? 0), "x-storage-last-modified": meta.lastModified ?? "" },
  });
}
