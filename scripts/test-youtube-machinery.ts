/**
 * Machinery test for the YouTube importer engine: exercises the exact
 * downloadYouTubeVideo code path used by /api/youtube/import against a
 * directly-reachable public-domain sample video (Blender test CDN),
 * verifying: progress callbacks, disk-chunked download, final file.
 *
 * Run with: bun scripts/test-youtube-machinery.ts
 */
import { downloadYouTubeVideo } from "../src/lib/youtube";
import fs from "fs";

const OUT_DIR = "/home/z/my-project/storage/tmp/importer_test";
const URL = "https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4";

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let progressCalls = 0;
  let lastPercent = 0;

  const result = await downloadYouTubeVideo({
    url: URL,
    outDir: OUT_DIR,
    onProgress: (p) => {
      progressCalls++;
      lastPercent = p.percent;
    },
    onLog: (line) => console.log("[log]", line.slice(0, 110)),
  });

  console.log("---");
  console.log("progress callbacks:", progressCalls, "| last percent:", lastPercent);
  console.log("file:", result.filePath);
  const stat = fs.statSync(result.filePath);
  console.log("size MB:", Math.round(stat.size / 1024 / 10) / 100);
  if (!stat.size) throw new Error("empty file");
  if (progressCalls === 0) throw new Error("no progress callbacks fired");
  console.log("MACHINERY TEST PASSED");
}

main().catch((e) => { console.error("FAILED:", (e as Error).message); process.exit(1); });
