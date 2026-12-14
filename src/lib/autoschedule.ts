import { db } from "@/lib/db";
import { getSettings, type StudioSettings } from "@/lib/settings";
import { ytConnected } from "@/lib/youtubePublish";
import { romanceConnected } from "@/lib/romance";
import { tipsConnected } from "@/lib/tips";
import { wildConnected } from "@/lib/wild";

/* ── AUTO-SCHEDULE: daily sequential publishing slots for ALL channels ──
 *
 *  Every connected channel gets up to 3 publishes/day at golden hours
 *  (Morocco time UTC+1: 12:00 / 18:00 / 21:00 → 11:00 / 17:00 / 20:00 UTC),
 *  filled sequentially from the best-scoring approved clips.
 *  Slots already booked (scheduledAt set) are never double-booked.
 * ──────────────────────────────────────────────────────────────────── */

// Golden publishing slots — server runs UTC; Morocco is UTC+1 year-round.
const SLOT_HOURS_UTC = [11, 17, 20];
const HORIZON_DAYS = 4; // fill up to 4 days ahead (12 slots max per channel)
const MAX_CLIPS_PER_CHANNEL = 9;

type ModuleKey = "main" | "romance" | "tips" | "wild";

export interface AutoScheduleResult {
  module: ModuleKey;
  connected: boolean;
  scheduled: { id: string; title: string; score: number; scheduledAt: string }[];
  skipped: string; // reason when not connected or nothing to schedule
}

/** Next free golden slots for a module (no double-booking, ordered). */
async function nextFreeSlots(module: ModuleKey, count: number): Promise<Date[]> {
  const taken = await (async () => {
    switch (module) {
      case "main":
        return (await db.clip.findMany({ where: { scheduledAt: { not: null }, youtubeId: null }, select: { scheduledAt: true } }))
      case "romance":
        return (await db.romanceClip.findMany({ where: { scheduledAt: { not: null }, youtubeId: null }, select: { scheduledAt: true } }))
      case "tips":
        return (await db.tipsClip.findMany({ where: { scheduledAt: { not: null }, youtubeId: null }, select: { scheduledAt: true } }))
      case "wild":
        return (await db.wildClip.findMany({ where: { scheduledAt: { not: null }, youtubeId: null }, select: { scheduledAt: true } }))
    }
  })();

  const takenMs = taken
    .map((t) => (t.scheduledAt ? new Date(t.scheduledAt).getTime() : 0))
    .filter(Boolean);

  const slots: Date[] = [];
  const now = Date.now();
  const windowStart = now + 10 * 60_000; // never schedule less than 10 min ahead
  for (let d = 0; d < HORIZON_DAYS && slots.length < count; d++) {
    for (const h of SLOT_HOURS_UTC) {
      if (slots.length >= count) break;
      const base = new Date();
      base.setUTCHours(h, 0, 0, 0);
      base.setUTCDate(base.getUTCDate() + d);
      const ts = base.getTime();
      if (ts < windowStart) continue;
      // skip if a slot for this module already sits within ±90s of this time
      if (takenMs.some((t) => Math.abs(t - ts) < 90_000)) continue;
      slots.push(base);
    }
  }
  return slots;
}

async function fetchUnscheduled(module: ModuleKey, limit: number) {
  const base = { status: "approved", youtubeId: null, scheduledAt: null } as const;
  switch (module) {
    case "main":
      return db.clip.findMany({ where: base, orderBy: { score: "desc" }, take: limit });
    case "romance":
      return db.romanceClip.findMany({ where: base, orderBy: { score: "desc" }, take: limit });
    case "tips":
      return db.tipsClip.findMany({ where: base, orderBy: { score: "desc" }, take: limit });
    case "wild":
      return db.wildClip.findMany({ where: base, orderBy: { score: "desc" }, take: limit });
  }
}

async function setScheduled(module: ModuleKey, id: string, at: Date): Promise<void> {
  switch (module) {
    case "main": await db.clip.update({ where: { id }, data: { scheduledAt: at, status: "approved" } }); break;
    case "romance": await db.romanceClip.update({ where: { id }, data: { scheduledAt: at, status: "approved" } }); break;
    case "tips": await db.tipsClip.update({ where: { id }, data: { scheduledAt: at, status: "approved" } }); break;
    case "wild": await db.wildClip.update({ where: { id }, data: { scheduledAt: at, status: "approved" } }); break;
  }
}

/** Fill golden slots sequentially for every connected channel. */
export async function autoScheduleAll(): Promise<AutoScheduleResult[]> {
  const settings = await getSettings();
  const out: AutoScheduleResult[] = [];

  const modules: { key: ModuleKey; connected: boolean; label: string }[] = (() => {
    const wildConn = wildConnected(settings);
    // The romance-named channel is owned-autonomous: when WILD publishes
    // there (creds fallback), skip romance scheduling so one channel never
    // gets double-booked by two modules at the same golden slot.
    return [
      { key: "main", connected: ytConnected(settings), label: "الرئيسية" },
      { key: "romance", connected: romanceConnected(settings) && !wildConn, label: "Romance" },
      { key: "tips", connected: tipsConnected(settings), label: "TIPS" },
      { key: "wild", connected: wildConn, label: "WILD (الرومانسية)" },
    ];
  })();

  for (const m of modules) {
    if (!m.connected) {
      out.push({ module: m.key, connected: false, scheduled: [], skipped: `قناة ${m.label} ماشي مربوطة` });
      continue;
    }
    const clips = await fetchUnscheduled(m.key, MAX_CLIPS_PER_CHANNEL);
    if (clips.length === 0) {
      out.push({ module: m.key, connected: true, scheduled: [], skipped: "ماكاينش كليبات approved بلا جدولة" });
      continue;
    }
    const slots = await nextFreeSlots(m.key, clips.length);
    const scheduled: AutoScheduleResult["scheduled"] = [];
    for (let i = 0; i < Math.min(clips.length, slots.length); i++) {
      const clip = clips[i];
      const at = slots[i];
      await setScheduled(m.key, clip.id, at);
      scheduled.push({
        id: clip.id,
        title: clip.title || "(بلا عنوان)",
        score: Math.round((clip as unknown as { score: number }).score ?? 0),
        scheduledAt: at.toISOString(),
      });
    }
    out.push({
      module: m.key,
      connected: true,
      scheduled,
      skipped: slots.length < clips.length
        ? `جدو ${scheduled.length} من ${clips.length} — الأماكن الذهبية معمرين، الباقي فالدور`
        : scheduled.length === 0
          ? "الأماكن الذهبية كاملين معمورين حتى " + `${HORIZON_DAYS} أيام`
          : "",
    });
  }
  return out;
}

/** EXTRA slots: "other times" tier — every 3h starting from the next full
 *  hour (so the first clip goes out almost immediately), skipping slots
 *  already booked on the main channel. Used by action "schedule-extra". */
export async function autoScheduleExtra(count: number): Promise<AutoScheduleResult> {
  const settings = await getSettings();
  if (!ytConnected(settings)) {
    return { module: "main", connected: false, scheduled: [], skipped: "القناة الرئيسية ماشي مربوطة" };
  }
  const taken = (await db.clip.findMany({ where: { scheduledAt: { not: null }, youtubeId: null }, select: { scheduledAt: true } }))
    .map((t) => (t.scheduledAt ? new Date(t.scheduledAt).getTime() : 0))
    .filter(Boolean);
  const clips = await db.clip.findMany({
    where: { status: "approved", youtubeId: null, scheduledAt: null },
    orderBy: { score: "desc" },
    take: count,
  });
  if (clips.length === 0) {
    return { module: "main", connected: true, scheduled: [], skipped: "ماكاينش كليبات approved بلا جدولة" };
  }

  // build candidate slots: first one ~30min from now ("دابا" tier),
  // then every 3h, up to 4 days ahead
  const slots: Date[] = [];
  const first = new Date(Math.ceil((Date.now() + 27 * 60_000) / (15 * 60_000)) * 15 * 60_000);
  for (let i = 0; slots.length < count && i < 32; i++) {
    const ts = new Date(first.getTime() + i * 3 * 3600_000);
    if (taken.some((t) => Math.abs(t - ts.getTime()) < 120_000)) continue;
    slots.push(ts);
  }

  const scheduled: AutoScheduleResult["scheduled"] = [];
  for (let i = 0; i < Math.min(clips.length, slots.length); i++) {
    await db.clip.update({ where: { id: clips[i].id }, data: { scheduledAt: slots[i], status: "approved" } });
    scheduled.push({
      id: clips[i].id,
      title: clips[i].title || "(بلا عنوان)",
      score: Math.round(clips[i].score ?? 0),
      scheduledAt: slots[i].toISOString(),
    });
  }
  return {
    module: "main",
    connected: true,
    scheduled,
    skipped: slots.length < clips.length ? `جدو ${scheduled.length} من ${clips.length}` : "",
  };
}
