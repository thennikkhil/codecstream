import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createDecipheriv } from "node:crypto";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { toNodeHandler } from "better-auth/node";
import sharp from "sharp";
import { MAX_THUMBNAIL_BYTES } from "@codecstream/shared";

// Only disposable loopback services. Do not load developer credentials or call AWS.
const database = "codec_test_" + randomBytes(8).toString("hex");
const dir = await mkdtemp(join(tmpdir(), "codec-release-"));
const media = join(dir, "sample.mp4");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=size=96x64:rate=4", "-t", "9", "-c:v", "libx264", media]);
const narrated = join(dir, "narrated.mp4");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=size=480x480:rate=4", "-f", "lavfi",
  "-i", "sine=frequency=440", "-t", "9", "-c:v", "libx264", "-c:a", "aac", narrated]);
let sourceDownloads = 0;
const stored = new Map();
const storage = createServer(async (req, res) => {
  const operation = String(req.headers["x-amz-target"] ?? "").split(".").at(-1);
  if (operation === "GetTranscriptionJob") {
    res.end(JSON.stringify({ TranscriptionJob: { TranscriptionJobStatus: "COMPLETED",
      Transcript: { TranscriptFileUri: endpoint + "/speech.json" }, LanguageCode: "en-US" } }));
  } else if (req.url === "/speech.json") {
    res.end(JSON.stringify({ results: { items: [{ type: "pronunciation", start_time: "0.2", end_time: "0.8",
      alternatives: [{ content: "fixture" }] }] } }));
  } else if (req.method === "PUT") {
    const parts = [];
    for await (const part of req) parts.push(part);
    stored.set(new URL(req.url, "http://fixture").pathname, Buffer.concat(parts));
    res.end();
  } else if (req.method === "POST" && req.url.includes("uploads")) {
    res.setHeader("Content-Type", "application/xml");
    res.end("<InitiateMultipartUploadResult><UploadId>fixture-upload</UploadId></InitiateMultipartUploadResult>");
  } else if (req.method === "DELETE") {
    stored.delete(new URL(req.url, "http://fixture").pathname);
    res.writeHead(204).end();
  } else if (req.method === "GET") {
    sourceDownloads++;
    res.end(await readFile(req.url.includes("narrated.mp4") ? narrated : media));
  } else { res.writeHead(200); res.end("{}"); }
}).listen(0, "127.0.0.1");
await once(storage, "listening");
const endpoint = "http://127.0.0.1:" + storage.address().port;
Object.assign(process.env, {
  NODE_ENV: "test", DOTENV_CONFIG_PATH: "/dev/null", AWS_EC2_METADATA_DISABLED: "true",
  MONGODB_URI: "mongodb://127.0.0.1:27029/" + database + "?replicaSet=codecTest&directConnection=true",
  REDIS_URL: "redis://127.0.0.1:26379", AWS_REGION: "us-east-1", S3_BUCKET: "fixture",
  AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_ENDPOINT_URL_S3: endpoint,
  AWS_ENDPOINT_URL_TRANSCRIBE: endpoint, WORK_DIR: dir, CDN_BASE_URL: endpoint, PUBLIC_APP_URL: endpoint,
  BETTER_AUTH_URL: endpoint, DASHBOARD_ORIGIN: endpoint, RESEND_API_KEY: "", DEMO_EMAIL: "demo@example.test",
  BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), KEY_ENCRYPTION_SECRET: randomBytes(32).toString("base64"),
});
const { db, mongo } = await import("../src/db.ts");
const workerDb = await import("../../worker/src/db.ts");
const { videos, ensureIndexes } = await import("../src/collections.ts");
const { reserveUpload, ensureQuotaIndexes } = await import("../src/uploadQuota.ts");
const { uploadsRouter } = await import("../src/routes/uploads.ts");
const { videosRouter } = await import("../src/routes/videos.ts");
const { playbackRouter } = await import("../src/routes/playback.ts");
const { keysRouter } = await import("../src/routes/keys.ts");
const { auth } = await import("../src/auth.ts");
const { redis } = await import("../src/redis.ts");
const { processQueue, reconcileTranscripts } = await import("../src/queue.ts");
const { processVideo } = await import("../../worker/src/process.ts");
const { encryptKey } = await import("../../worker/src/crypto.ts");
const app = express();
app.all("/api/auth/*splat", toNodeHandler(auth));
app.use(express.json(), playbackRouter);
app.use("/videos", videosRouter);
app.use("/uploads", uploadsRouter);
app.use("/keys", keysRouter);
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
await ensureIndexes();
await ensureQuotaIndexes();
after(async () => {
  server.close(); storage.close(); redis.disconnect();
  await processQueue.close();
  await db.dropDatabase();
  await Promise.all([mongo.close(), workerDb.mongo.close(), rm(dir, { recursive: true, force: true })]);
});

async function account(email) {
  const password = "DemoPassword!123";
  const { user } = await auth.api.signUpEmail({ body: { email, password, name: "Fixture" } });
  await db.collection("user").updateOne({ email }, { $set: { emailVerified: true } });
  const response = await auth.api.signInEmail({ asResponse: true, body: { email, password } });
  return { id: user.id, Cookie: response.headers.getSetCookie().map(c => c.split(";")[0]).join("; ") };
}

test("only the owner manages sharing; revocation covers metadata and encryption keys", async () => {
  const owner = await account("owner@example.test");
  const other = await account("other@example.test");
  const demo = await account("demo@example.test");
  const id = new ObjectId();
  const key = randomBytes(16);
  await videos.insertOne({ _id: id, ownerId: owner.id, status: "ready", masterKey: "master.m3u8",
    renditions: [{ name: "360p", keyEnc: encryptKey(key) }] });
  const toggle = (who, enabled, requestOrigin = endpoint) => fetch(origin + "/videos/" + id + "/sharing", {
    method: "PUT", headers: { Cookie: who.Cookie, Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify({ enabled }),
  });
  assert.equal((await toggle(owner, true, "https://untrusted.example")).status, 403);
  assert.equal((await toggle(other, true)).status, 404);
  assert.equal((await fetch(origin + "/videos/" + id, { headers: { Cookie: other.Cookie } })).status, 404);
  assert.equal((await toggle(demo, true)).status, 403);
  assert.equal((await fetch(origin + "/videos/" + id)).status, 401);
  const { shareSecret: secret, shareExpiresAt } = await (await toggle(owner, true)).json();
  assert.equal(typeof secret, "string");
  assert.ok(Date.parse(shareExpiresAt) > Date.now());
  assert.equal((await videos.findOne({ _id: id })).shareSecret, undefined);
  assert.equal((await (await toggle(owner, true)).json()).shareSecret, secret);
  const ownerDetails = await fetch(origin + "/videos/" + id, { headers: { Cookie: owner.Cookie } });
  assert.equal((await ownerDetails.json()).shareSecret, secret);
  assert.equal(ownerDetails.headers.get("cache-control"), "private, no-store");
  const headers = { Authorization: "Share " + secret };
  const shared = () => fetch(origin + "/shared/" + id, { headers });
  const getKey = (query = "") => fetch(origin + "/keys/" + id + query, { headers });
  assert.equal((await shared()).status, 200);
  assert.deepEqual(Buffer.from(await (await getKey("?rendition=360p")).arrayBuffer()), key);
  assert.equal((await getKey()).status, 404);
  await videos.updateOne({ _id: id }, { $set: { keyEnc: encryptKey(key) } });
  assert.deepEqual(Buffer.from(await (await getKey()).arrayBuffer()), key);
  await videos.updateOne({ _id: id }, { $set: { "share.expiresAt": new Date(0) } });
  const expiredDetails = await fetch(origin + "/videos/" + id, { headers: { Cookie: owner.Cookie } });
  assert.equal((await expiredDetails.json()).shareSecret, null);
  assert.equal((await shared()).status, 404);
  assert.equal((await getKey("?rendition=360p")).status, 404);

  const renewed = (await (await toggle(owner, true)).json()).shareSecret;
  assert.notEqual(renewed, secret);
  const sharedWith = value => fetch(origin + "/shared/" + id, { headers: { Authorization: "Share " + value } });
  assert.equal((await sharedWith(renewed)).status, 200);
  await toggle(owner, false);
  assert.equal((await sharedWith(renewed)).status, 404);

  const legacy = randomBytes(32).toString("base64url");
  await videos.updateOne({ _id: id }, { $set: { shareSecret: legacy } });
  assert.equal((await sharedWith(legacy)).status, 200);
  assert.equal((await (await toggle(owner, true)).json()).shareSecret, legacy);
  await toggle(owner, false);
  assert.equal((await sharedWith(legacy)).status, 404);
});

test("password reset requests share an atomic per-email rate limit", async () => {
  const email = `cooldown-${database}@example.test`;
  const requestReset = email => fetch(origin + "/api/auth/request-password-reset", {
    method: "POST", headers: { Origin: endpoint, "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const replies = await Promise.all(Array.from({ length: 6 }, (_, index) =>
    requestReset(index % 2 ? email.toUpperCase() : email)));
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 200, 200, 200, 200, 429]);
  assert.ok(Number(replies.find(reply => reply.status === 429).headers.get("retry-after")) > 0);
  assert.equal((await requestReset("different@example.test")).status, 200);
});

test("concurrent upload admissions respect active and daily reservations", async () => {
  const race = (ownerId, maxActive, maxPerDay) => Promise.all(Array.from({ length: 8 }, () =>
    reserveUpload(ownerId, new ObjectId(), { maxActive, maxPerDay })));
  assert.deepEqual((await race("active", 1, 8)).sort(), [null, ...Array(7).fill("too_many_active_uploads")].sort());
  assert.deepEqual((await race("daily", 8, 3)).sort(), [null, null, null, ...Array(5).fill("daily_upload_limit")].sort());
});

test("the owner can upload, replace, and restore a video thumbnail", async () => {
  const owner = await account("thumbnail@example.test");
  const other = await account("thumbnail-other@example.test");
  const id = new ObjectId();
  const thumbnailKey = `hls/${id}/thumb.jpg`;
  await videos.insertOne({ _id: id, ownerId: owner.id, status: "ready", thumbnailKey, masterKey: "master.m3u8" });
  const videoPath = `${origin}/videos/${id}`;
  const image = await sharp({
    create: { width: 1600, height: 900, channels: 3, background: "#0e4e9f" },
  }).png().toBuffer();
  const put = (Cookie, body = image, type = "image/png") => fetch(videoPath + "/thumbnail", {
    method: "PUT", headers: { Cookie, Origin: endpoint, "Content-Type": type }, body,
  });
  const reset = Cookie => fetch(videoPath + "/thumbnail", { method: "DELETE", headers: { Cookie, Origin: endpoint } });
  assert.equal((await put("")).status, 401);
  assert.equal((await put(other.Cookie)).status, 404);
  assert.equal((await reset(other.Cookie)).status, 404);
  assert.equal((await put(owner.Cookie, image, "image/gif")).status, 415);
  assert.equal((await put(owner.Cookie, Buffer.from("invalid"))).status, 400);
  const oversized = await put(owner.Cookie, Buffer.alloc(MAX_THUMBNAIL_BYTES + 1));
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).error, "thumbnail_too_large");

  const first = await (await put(owner.Cookie)).json();
  assert.equal(first.hasCustomThumbnail, true);
  assert.match(first.thumbnailUrl, /\/thumbnails\/[^/]+\.jpg$/);
  const fixtureKey = url => "/fixture" + new URL(url).pathname;
  const { format, width, height } = await sharp(stored.get(fixtureKey(first.thumbnailUrl))).metadata();
  assert.deepEqual({ format, width, height }, { format: "jpeg", width: 1280, height: 720 });
  const detail = await (await fetch(videoPath, { headers: { Cookie: owner.Cookie } })).json();
  assert.equal(detail.thumbnailUrl, first.thumbnailUrl);
  const library = await (await fetch(origin + "/videos", { headers: { Cookie: owner.Cookie } })).json();
  assert.equal(library.videos.find(video => video.id === String(id)).thumbnailUrl, first.thumbnailUrl);
  const share = await fetch(videoPath + "/sharing", {
    method: "PUT", headers: { Cookie: owner.Cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  const { shareSecret } = await share.json();
  const publicDetails = async () => (await fetch(origin + "/shared/" + id, {
    headers: { Authorization: "Share " + shareSecret },
  })).json();
  assert.equal((await publicDetails()).thumbnailUrl, first.thumbnailUrl);

  const second = await (await put(owner.Cookie)).json();
  assert.notEqual(second.thumbnailUrl, first.thumbnailUrl);
  assert.equal(stored.has(fixtureKey(first.thumbnailUrl)), false);
  assert.equal(stored.has(fixtureKey(second.thumbnailUrl)), true);
  assert.deepEqual(await (await reset(owner.Cookie)).json(), {
    thumbnailUrl: `${endpoint}/${thumbnailKey}`, hasCustomThumbnail: false,
  });
  assert.equal(stored.has(fixtureKey(second.thumbnailUrl)), false);
  assert.equal((await publicDetails()).thumbnailUrl, `${endpoint}/${thumbnailKey}`);
});

test("retry after encode resumes transcription without overwriting playable video", async () => {
  const _id = new ObjectId();
  await videos.insertOne({ _id, status: "ready", transcriptStatus: "processing", keyEnc: "unchanged" });
  const before = sourceDownloads;
  await processVideo({ data: { videoId: _id.toString(), s3Key: "source.mp4" } });
  const video = await videos.findOne({ _id });
  assert.equal(sourceDownloads, before + 1);
  assert.equal(video.status, "ready");
  assert.equal(video.keyEnc, "unchanged");
  // The synthetic source has no audio; transcription terminates and deletion can proceed.
  assert.equal(video.transcriptStatus, "failed");
  await videos.updateOne({ _id }, { $set: { transcriptStatus: "processing", updatedAt: new Date(0) } });
  await reconcileTranscripts(async () => "active");
  assert.equal((await videos.findOne({ _id })).transcriptStatus, "processing");
  await reconcileTranscripts(async () => "completed");
  assert.equal((await videos.findOne({ _id })).transcriptStatus, "failed");
});

test("new HLS segments have distinct IVs and decrypt to transport streams", async () => {
  const { transcodeRendition } = await import("../../worker/src/ffmpeg.ts");
  const key = randomBytes(16);
  await writeFile(join(dir, "key"), key);
  const keyInfo = join(dir, "key.info");
  await writeFile(keyInfo, endpoint + "/keys/video?rendition=64p\n" + join(dir, "key") + "\n");
  await transcodeRendition({ input: media, outDir: dir, keyInfo, timeoutMs: 30000, height: 64,
    videoKbps: 100, audioKbps: 32, hasAudio: false, preset: "ultrafast", durationSec: 9, onProgress() {} });
  const playlist = await readFile(join(dir, "index.m3u8"), "utf8");
  const ivs = [...playlist.matchAll(/IV=0x([\da-f]+)/gi)].map(m => m[1]);
  const segments = playlist.split("\n").filter(line => line.endsWith(".ts"));
  assert.ok(segments.length >= 2);
  assert.equal(new Set(ivs).size, segments.length);
  for (const [i, name] of segments.entries()) {
    const cipher = createDecipheriv("aes-128-cbc", key, Buffer.from(ivs[i], "hex"));
    const clear = Buffer.concat([cipher.update(await readFile(join(dir, name))), cipher.final()]);
    assert.equal(clear[0], 0x47);
  }
});

test("normal upload admission transfers quota, and the worker publishes usable rendition keys", async () => {
  const owner = await account("upload@example.test");
  const headers = { Cookie: owner.Cookie, "Content-Type": "application/json" };
  const create = () => fetch(origin + "/uploads", { method: "POST", headers,
    body: JSON.stringify({ filename: "sample.mp4", size: 1024, contentType: "video/mp4" }) });
  const response = await create();
  assert.equal(response.status, 201);
  const { videoId, uploadId } = await response.json();
  assert.equal((await create()).status, 429);
  const part = await fetch(origin + "/uploads/" + uploadId + "/parts", { method: "POST", headers,
    body: JSON.stringify({ partNumbers: [1] }) });
  const { urls } = await part.json();
  assert.ok(new URL(urls[0].url).searchParams.get("X-Amz-SignedHeaders").includes("content-length"));

  const _id = new ObjectId(videoId);
  await videos.updateOne({ _id }, { $set: { status: "uploaded" } });
  await processVideo({ data: { videoId, s3Key: "narrated.mp4" }, updateProgress: async () => {} });
  const ready = await videos.findOne({ _id });
  assert.equal(ready.status, "ready");
  assert.equal(ready.transcriptStatus, "ready");
  assert.equal((await db.collection("transcriptChunks").findOne({ videoId })).text, "fixture");
  const share = await fetch(origin + "/videos/" + videoId + "/sharing", { method: "PUT", headers,
    body: JSON.stringify({ enabled: true }) });
  const { shareSecret } = await share.json();
  const keys = new Set();
  for (const rendition of ["480p", "360p"]) {
    const prefix = "/fixture/hls/" + videoId + "/" + rendition + "/";
    const playlist = stored.get(prefix + "index.m3u8").toString();
    const [, uri, iv] = playlist.match(/URI="([^"]+)",IV=0x([a-f0-9]+)/);
    const keyUrl = new URL(uri);
    const response = await fetch(origin + keyUrl.pathname.slice(4) + keyUrl.search, {
      headers: { Authorization: "Share " + shareSecret },
    });
    assert.equal(response.status, 200);
    const key = Buffer.from(await response.arrayBuffer());
    keys.add(key.toString("hex"));
    const decipher = createDecipheriv("aes-128-cbc", key, Buffer.from(iv, "hex"));
    const clear = Buffer.concat([decipher.update(stored.get(prefix + "seg_00000.ts")), decipher.final()]);
    assert.equal(clear[0], 0x47);
  }
  assert.equal(keys.size, 2);
});
