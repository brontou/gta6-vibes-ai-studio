// Transfer YouTube OAuth credentials from settings DB to .env (masked, no display)
const { PrismaClient } = require("@prisma/client");
const fs = require("fs");

(async () => {
  const p = new PrismaClient();
  const rows = await p.setting.findMany();
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  await p.$disconnect();

  const envPath = "/home/z/my-project/.env";
  let env = fs.readFileSync(envPath, "utf8");

  const pairs = {
    YOUTUBE_CLIENT_ID: map["ytClientId"] || "",
    YOUTUBE_CLIENT_SECRET: map["ytClientSecret"] || "",
    YOUTUBE_REFRESH_TOKEN: map["ytRefreshToken"] || "",
  };

  let changed = 0;
  for (const [k, v] of Object.entries(pairs)) {
    if (!v) { console.log(k + ": SKIP (empty in settings)"); continue; }
    const line = k + '="' + v + '"';
    const re = new RegExp("^" + k + "=.*$", "m");
    if (re.test(env)) {
      env = env.replace(re, line);
    } else {
      env = env.trimEnd() + "\n" + line + "\n";
    }
    changed++;
    console.log(k + ": WRITTEN (" + v.length + " chars)");
  }

  fs.writeFileSync(envPath, env);
  console.log("Done. " + changed + " variables written to .env");
})().catch((e) => { console.error("ERR:", e.message); process.exit(1); });
