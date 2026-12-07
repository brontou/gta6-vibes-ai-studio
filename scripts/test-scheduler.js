// Test the isolated scheduler API end-to-end (no real YouTube upload:
// the test clip points to a nonexistent file so publish fails safely).
const BASE = "http://localhost:3000/api/scheduler";
const { PrismaClient } = require("@prisma/client");
const db = new PrismaClient();

async function api(path, body) {
  const r = await fetch(BASE + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => null) };
}

(async () => {
  const video = await db.video.findFirst();
  if (!video) { console.log("NO VIDEO in db — skip"); process.exit(0); }
  const clip = await db.clip.create({
    data: {
      videoId: video.id, startSec: 10, endSec: 25,
      path: "/nonexistent/test_sched.mp4", thumbPath: "/nonexistent/t.jpg",
      title: "TEST-SCHED", status: "approved", hashtags: "[]", score: 5,
    },
  });
  console.log("test clip:", clip.id);

  // 1. schedule 2 min in future
  const at = new Date(Date.now() + 120_000).toISOString();
  let res = await api("", { action: "schedule", clipId: clip.id, at });
  console.log("schedule future:", res.status, JSON.stringify(res.data).slice(0, 120));

  // 2. queue shows it
  res = await api("");
  console.log("queue:", res.data.queue.length, "item due:", res.data.queue[0]?.due);

  // 3. schedule in the past → 400
  res = await api("", { action: "schedule", clipId: clip.id, at: new Date(Date.now() - 999_000).toISOString() });
  console.log("schedule past:", res.status, res.data?.error);

  // 4. cancel
  res = await api("", { action: "cancel", clipId: clip.id });
  console.log("cancel:", res.status, JSON.stringify(res.data));
  res = await api("");
  console.log("queue after cancel:", res.data.queue.length);

  // 5. make it due (past) directly in DB, then tick → publish attempt fails safely
  await db.clip.update({ where: { id: clip.id }, data: { scheduledAt: new Date(Date.now() - 5_000) } });
  res = await api("", { action: "tick" });
  console.log("tick due:", res.status, "processed:", res.data?.processed, "result:", JSON.stringify(res.data?.results));

  // 6. failure keeps scheduledAt so it can be retried later
  const after = await db.clip.findUnique({ where: { id: clip.id } });
  console.log("after failed tick → youtubeId:", after.youtubeId, "| scheduledAt kept:", !!after.scheduledAt);

  // cleanup
  await db.clip.delete({ where: { id: clip.id } });
  console.log("cleaned up ✅");
  await db.$disconnect();
})();
