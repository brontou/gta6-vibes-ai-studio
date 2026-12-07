// Restore good YouTube OAuth values from .env back into settings DB (masked)
const { PrismaClient } = require("@prisma/client");
const fs = require("fs");

(async () => {
  // 1. Read good values from .env
  const env = fs.readFileSync("/home/z/my-project/.env", "utf8");
  const get = (k) => {
    const m = env.match(new RegExp("^" + k + '=\\"?([^"\\n]+)\\"?$', "m"));
    return m ? m[1] : "";
  };
  const good = {
    ytClientId: get("YOUTUBE_CLIENT_ID"),
    ytClientSecret: get("YOUTUBE_CLIENT_SECRET"),
    ytRefreshToken: get("YOUTUBE_REFRESH_TOKEN"),
  };

  for (const [k, v] of Object.entries(good)) {
    if (!v) { console.log(k + ": MISSING in .env!"); process.exit(1); }
  }
  console.log("Read from .env: secret=" + good.ytClientSecret.length + " chars, refresh=" + good.ytRefreshToken.length + " chars");

  // 2. Upsert into settings DB
  const p = new PrismaClient();
  for (const [key, value] of Object.entries(good)) {
    await p.setting.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    });
    console.log(key + ": RESTORED");
  }
  await p.$disconnect();
})().catch((e) => { console.error("ERR:", e.message); process.exit(1); });
