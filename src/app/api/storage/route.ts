import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSettings, saveSettings } from "@/lib/settings";
import {
  storageConfigured, getStorageConfig, listStorageObjects, resetStaleTransfers,
  storageUploadInFlight, applyRetention, getTransferProgress,
} from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Storage dashboard data:
 *  - provider + config status (secrets are NEVER included in this response)
 *  - external usage: object count + total size
 *  - per-video sync state (local vs external) + live transfer progress
 *  - interrupted-transfer recovery (stale rows reset automatically)
 */
export async function GET() {
  const cfg = await getStorageConfig();
  const stale = await resetStaleTransfers(); // recover rows stuck after restarts

  const videos = await db.video.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
  const listing = await listStorageObjects();
  const settings = await getSettings();

  const videosOut = videos.map((v) => ({
    id: v.id,
    filename: v.filename,
    status: v.status,
    sizeMb: v.sizeMb,
    durationSec: v.durationSec,
    createdAt: v.createdAt,
    localExists: !!v.path,
    storageKey: v.storageKey,
    storageStatus: v.storageStatus,
    storageUploadedAt: v.storageUploadedAt,
    storageError: v.storageError,
    uploading: storageUploadInFlight(v.id),
    progress: getTransferProgress(v.id),
  }));

  return NextResponse.json({
    configured: await storageConfigured(),
    provider: cfg?.provider ?? null,
    bucket: cfg?.bucket ?? null,
    prefix: cfg?.prefix ?? null,
    endpoint: cfg?.endpoint ?? null,
    usage: {
      objects: listing.objects.length,
      totalMb: listing.totalMb,
      videos: listing.objects.filter((o) => o.isVideo).length,
    },
    listing: listing.ok ? listing.objects.slice(0, 500) : [],
    listingError: listing.error ?? null,
    videos: videosOut,
    staleReset: stale,
    settings: {
      storageUploadEnabled: settings.storageUploadEnabled,
      storageDeleteLocalAfterUpload: settings.storageDeleteLocalAfterUpload,
      storageRetentionDays: settings.storageRetentionDays,
    },
  });
}

/** Update storage settings (retention, auto-upload, delete-local). */
export async function PATCH(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const patch: Record<string, string> = {};
  if (typeof body.storageUploadEnabled === "boolean") patch.storageUploadEnabled = String(body.storageUploadEnabled);
  if (typeof body.storageDeleteLocalAfterUpload === "boolean") patch.storageDeleteLocalAfterUpload = String(body.storageDeleteLocalAfterUpload);
  if (typeof body.storageRetentionDays === "number") patch.storageRetentionDays = String(Math.max(0, Math.min(3650, Math.round(body.storageRetentionDays))));
  const saved = await saveSettings(patch);
  return NextResponse.json({ settings: saved });
}

/** Run retention pruning now (delete objects older than the configured days). */
export async function POST() {
  const result = await applyRetention();
  return NextResponse.json(result);
}
