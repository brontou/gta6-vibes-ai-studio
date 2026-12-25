/**
 * One-shot debug: call evaluateWildFrames on a real frame via the build-run lib.
 * Usage: node scripts/test-glm-eval.mjs
 */
import { evaluateWildFrames } from "/home/z/build-run/src/lib/glm.ts";
import { PrismaClient } from "/home/z/my-project/node_modules/@prisma/client/index.js";

const db = new PrismaClient({ datasources: { db: { url: "file:/home/z/my-project/db/custom.db" } } });
const rows = await db.setting.findMany();
const settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));

const frame = process.argv[2] || "/home/z/build-run/storage/frames/cmxoz0ifd001fos912piof8ng_w7.jpg";
const res = await evaluateWildFrames([{ index: 0, framePath: frame }], settings);
console.log("RESULT:", JSON.stringify(res)?.slice(0, 400));
process.exit(0);
