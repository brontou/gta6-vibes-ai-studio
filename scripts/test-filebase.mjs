/**
 * Filebase real-world test suite for GTA 6 Vibes AI Studio.
 * Tests: 1) bucket create/exists  2) connection  3) round-trip upload/retrieve/verify/delete
 *        4) multipart upload of a real sample file  5) listing  6) invalid-credentials negative test
 * Run: node scripts/test-filebase.mjs
 */
import {
  S3Client, HeadBucketCommand, CreateBucketCommand, PutObjectCommand,
  GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command, HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { createHash, randomBytes } from "crypto";
import { readFileSync } from "fs";

// ── load .env manually ──
const envText = readFileSync("/home/z/my-project/.env", "utf8");
const env = Object.fromEntries(
  envText.split("\n").filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
);

const ACCESS = env.FILEBASE_ACCESS_KEY;
const SECRET = env.FILEBASE_SECRET_KEY;
const BUCKET = env.FILEBASE_BUCKET || "gta";
const ENDPOINT = env.FILEBASE_ENDPOINT || "https://s3.filebase.io";

let pass = 0, fail = 0;
const report = (name, ok, detail) => {
  console.log(`${ok ? "✅ PASS" : "❌ FAIL"}  ${name}${detail ? " — " + detail : ""}`);
  ok ? pass++ : fail++;
};

function client(key = ACCESS, secret = SECRET) {
  return new S3Client({
    region: "us-east-1",
    endpoint: ENDPOINT,
    credentials: { accessKeyId: key, secretAccessKey: secret },
    forcePathStyle: true,
    maxAttempts: 3,
  });
}

const s3 = client();

// ── 1. Bucket exists / create ──
let bucketOk = false;
try {
  await s3.send(new HeadBucketCommand({ Bucket: BUCKET }));
  bucketOk = true;
  report("bucket-exists", true, `${BUCKET} reachable via ${ENDPOINT}`);
} catch (e) {
  if (/404|NotFound|NoSuchBucket/i.test(`${e.Code ?? ""}${e.name}${e.message}`)) {
    try {
      await s3.send(new CreateBucketCommand({ Bucket: BUCKET }));
      bucketOk = true;
      report("bucket-created", true, BUCKET);
    } catch (e2) {
      report("bucket-create", false, e2.message);
    }
  } else {
    report("bucket-check", false, `${e.name}: ${e.message}`);
  }
}

if (bucketOk) {
  // ── 2. Round-trip: upload → retrieve → verify → delete ──
  const key = `gta-studio/test/roundtrip-${Date.now()}.txt`;
  const payload = Buffer.from(`GTA 6 Vibes Studio — Filebase round-trip test @ ${new Date().toISOString()}`);
  try {
    await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: payload, ContentType: "text/plain" }));
    const got = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    const body = Buffer.from(await got.Body.transformToByteArray());
    report("roundtrip-verify", Buffer.compare(body, payload) === 0, `${payload.length} bytes byte-for-byte`);
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
    report("roundtrip-delete", true, key);
  } catch (e) {
    report("roundtrip", false, `${e.name}: ${e.message}`);
  }

  // ── 3. Multipart upload of a real 20 MB sample (lib-storage, 8 MiB parts) ──
  const bigKey = `gta-studio/test/multipart-sample.bin`;
  const bigData = randomBytes(20 * 1024 * 1024);
  const bigHash = createHash("sha256").update(bigData).digest("hex");
  try {
    const up = new Upload({
      client: s3,
      params: { Bucket: BUCKET, Key: bigKey, Body: bigData, ContentType: "application/octet-stream" },
      queueSize: 4,
      partSize: 8 * 1024 * 1024,
      leavePartsOnError: false,
    });
    await up.done();
    const head = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: bigKey }));
    const sizeOk = head.ContentLength === bigData.length;
    const down = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: bigKey }));
    const chunk = await down.Body.transformToByteArray();
    const hashOk = createHash("sha256").update(Buffer.from(chunk)).digest("hex") === bigHash;
    report("multipart-20mb", sizeOk && hashOk, `size=${sizeOk} sha256=${hashOk}`);
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: bigKey }));
    report("multipart-cleanup", true);
  } catch (e) {
    report("multipart-20mb", false, `${e.name}: ${e.message}`);
  }

  // ── 4. Listing ──
  try {
    const lst = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: "gta-studio/", MaxKeys: 100 }));
    report("listing", true, `${lst.Contents?.length ?? 0} objects under gta-studio/`);
  } catch (e) {
    report("listing", false, e.message);
  }
}

// ── 5. Negative test: invalid credentials must be REJECTED ──
try {
  const bad = client("INVALIDKEY0000", "invalid-secret-0000000000000000000000");
  await bad.send(new ListObjectsV2Command({ Bucket: BUCKET, MaxKeys: 1 }));
  report("invalid-creds-rejected", false, "unexpectedly SUCCEEDED with bad credentials!");
} catch (e) {
  const code = e.Code ?? e.name ?? "";
  const ok = /403|InvalidAccessKeyId|SignatureDoesNotMatch|AccessDenied/i.test(`${code} ${e.message}`);
  report("invalid-creds-rejected", ok, `${code}: rejected as expected`);
}

console.log(`\n════════ RESULT: ${pass} passed, ${fail} failed ════════`);
process.exit(fail ? 1 : 0);
