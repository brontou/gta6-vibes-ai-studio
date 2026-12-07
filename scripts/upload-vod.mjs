import { PrismaClient } from "@prisma/client";
import { S3Client, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { createReadStream, statSync } from "fs";

const p = new PrismaClient();
const FILE = "/home/z/my-project/storage/uploads/670179976e9c_davyjones_gta6_vod.mp4";
const KEY = "gta-studio/videos/cmwz8x7fe0006npwc13ofr8m4/davyjones_gta6_vod.mp4";

async function main() {
  const settings = await p.setting.findMany();
  const s = Object.fromEntries(settings.map((r) => [r.key, r.value]));
  const cfg = {
    region: "us-east-1",
    endpoint: s.storageEndpoint || "https://s3.filebase.io",
    credentials: {
      accessKeyId: s.storageAccessKey,
      secretAccessKey: s.storageSecretKey,
    },
    forcePathStyle: true,
  };
  const client = new S3Client(cfg);
  const bytes = statSync(FILE).size;
  console.log("file bytes:", bytes);
  const upload = new Upload({
    client,
    params: { Bucket: s.storageBucket || "gta", Key: KEY, Body: createReadStream(FILE), ContentType: "video/mp4" },
    queueSize: 4,
    partSize: 8 * 1024 * 1024,
    leavePartsOnError: false,
  });
  upload.on("httpUploadProgress", (pr) => {
    const mb = Math.round((pr.loaded ?? 0) / 1048576);
    process.stdout.write(`\r${mb} MB`);
  });
  await upload.done();
  console.log("\nupload done, verifying…");
  const head = await client.send(new HeadObjectCommand({ Bucket: s.storageBucket || "gta", Key: KEY }));
  console.log("stored:", head.ContentLength, "match:", head.ContentLength === bytes);
  await p.$disconnect();
}
main().catch((e) => { console.error("\nFAILED:", e.message ?? e); process.exit(1); });
