/**
 * Standalone GLM vision eval test — bypasses TS imports.
 * Usage: node scripts/test-glm-raw.mjs <framePath>
 */
import ZAI from "/home/z/build-run/node_modules/z-ai-web-dev-sdk/dist/index.js";
import { readFile } from "node:fs/promises";

const frame = process.argv[2] || "/home/z/build-run/storage/frames/cmxoz0ifd001fos912piof8ng_w7.jpg";
const b64 = (await readFile(frame)).toString("base64");

const zai = await ZAI.create();
const res = await zai.chat.completions.create({
  model: "glm-4.6v",
  messages: [{
    role: "user",
    content: [
      { type: "text", text: 'Rate this GTA 6 gameplay frame 0-100 for entertainment value (action, chaos, funny). Respond ONLY JSON: {"score":N,"reason":"..."}' },
      { type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } },
    ],
  }],
});
console.log("RAW:", (res?.choices?.[0]?.message?.content ?? JSON.stringify(res)).slice(0, 300));
process.exit(0);
