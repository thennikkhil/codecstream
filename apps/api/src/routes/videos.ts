import { randomUUID } from "node:crypto";
import { raw, Router, type ErrorRequestHandler } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { AbortMultipartUploadCommand, DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { s3 } from "../s3";
import { MAX_THUMBNAIL_BYTES, ObjectIdString, THUMBNAIL_TYPES } from "@codecstream/shared";
import { env } from "../env";
import { chunks, settingsOf, uploads, videos, watchProgress, type VideoDoc } from "../collections";
import { requireAuth } from "../middleware/requireAuth";
import { newShare, shareDetails } from "../sharedVideo";
import { encodeThumbnail, videoThumbnail } from "../videoThumbnail";

export const videosRouter = Router();
videosRouter.use(requireAuth);

// Explicit allow-list: the encrypted key and storage paths never leave the server.
function toDto(v: VideoDoc) {
  const cdn = env.CDN_BASE_URL;
  const ready = v.status === "ready";
  return {
    id: v._id.toHexString(),
    title: v.title,
    status: v.status,
    progress: v.progress ?? 0,
    durationSec: v.durationSec ?? null,
    width: v.width ?? null,
    height: v.height ?? null,
    sizeBytes: v.sizeBytes,
    createdAt: v.createdAt,
    error: v.error ?? null,
    settings: settingsOf(v),
    renditions: (v.renditions ?? []).map((r) => ({ name: r.name, height: r.height, width: r.width })),
    ...videoThumbnail(v),
    playbackUrl: cdn && ready && v.masterKey ? `${cdn}/${v.masterKey}` : null,
  };
}

// GET /videos  -> the library (polled by the dashboard while anything is processing)
videosRouter.get("/", async (_req, res) => {
  const user = res.locals.user as { id: string };
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const list = await videos.find({
    ownerId: user.id,
    $or: [{ status: { $ne: "uploading" } }, { createdAt: { $gte: cutoff } }],
  }).sort({ createdAt: -1 }).limit(100).toArray();
  res.json({ videos: list.map(toDto) });
});

// GET /videos/:id
videosRouter.get("/:id", async (req, res) => {
  const user = res.locals.user as { id: string };
  if (!ObjectIdString.safeParse(req.params.id).success) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const v = await videos.findOne({ _id: new ObjectId(req.params.id), ownerId: user.id });
  if (!v) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.set("Cache-Control", "private, no-store").json({ ...toDto(v), ...shareDetails(v) });
});

videosRouter.put("/:id/sharing", async (req, res) => {
  if (!ObjectIdString.safeParse(req.params.id).success || typeof req.body?.enabled !== "boolean") {
    return void res.status(400).json({ error: "invalid_request" });
  }
  const filter = { _id: new ObjectId(req.params.id), ownerId: res.locals.user.id, status: "ready" as const };
  const now = new Date();
  const updated = await videos.findOneAndUpdate(filter, req.body.enabled
    ? [{ $set: { share: { $cond: [
      { $ifNull: ["$shareSecret", false] }, "$$REMOVE",
      { $cond: [{ $gt: ["$share.expiresAt", now] }, "$share", newShare(now)] },
    ] } } }]
    : { $unset: { shareSecret: "", share: "" } },
    { returnDocument: "after", projection: { share: 1, shareSecret: 1 } });
  if (!updated) return void res.status(404).json({ error: "not_found" });
  res.set("Cache-Control", "private, no-store").json(shareDetails(updated));
});

const thumbnailBody = raw({ type: [...THUMBNAIL_TYPES], limit: MAX_THUMBNAIL_BYTES, inflate: false });

async function removeThumbnail(key: string | undefined) {
  if (!key) return;
  try {
    await s3.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
  } catch {
    console.warn("Could not remove superseded custom thumbnail.");
  }
}

videosRouter.put("/:id/thumbnail", thumbnailBody, async (req, res) => {
  const parsedId = ObjectIdString.safeParse(req.params.id);
  if (!parsedId.success) return void res.status(404).json({ error: "not_found" });
  const filter = { _id: new ObjectId(parsedId.data), ownerId: res.locals.user.id, status: "ready" as const };
  if (!await videos.findOne(filter, { projection: { _id: 1 } })) {
    return void res.status(404).json({ error: "not_found" });
  }
  const contentType = req.is([...THUMBNAIL_TYPES]);
  if (!contentType || !Buffer.isBuffer(req.body)) {
    return void res.status(415).json({ error: "unsupported_thumbnail_type" });
  }
  const thumbnail = await encodeThumbnail(req.body, contentType);
  if (!thumbnail) return void res.status(400).json({ error: "invalid_thumbnail" });

  // A fresh URL avoids serving the previous image from the CDN cache.
  const customThumbnailKey = `hls/${parsedId.data}/thumbnails/${randomUUID()}.jpg`;
  await s3.send(new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: customThumbnailKey,
    Body: thumbnail,
    ContentType: "image/jpeg",
    CacheControl: "public, max-age=300",
  }));
  const previous = await videos.findOneAndUpdate(filter, { $set: { customThumbnailKey } }, { returnDocument: "before" });
  if (!previous) {
    await removeThumbnail(customThumbnailKey);
    return void res.status(404).json({ error: "not_found" });
  }
  await removeThumbnail(previous.customThumbnailKey);
  res.json(videoThumbnail({ customThumbnailKey }));
});

videosRouter.delete("/:id/thumbnail", async (req, res) => {
  const parsedId = ObjectIdString.safeParse(req.params.id);
  if (!parsedId.success) return void res.status(404).json({ error: "not_found" });
  const previous = await videos.findOneAndUpdate(
    { _id: new ObjectId(parsedId.data), ownerId: res.locals.user.id, status: "ready" },
    { $unset: { customThumbnailKey: "" } },
    { returnDocument: "before" },
  );
  if (!previous) return void res.status(404).json({ error: "not_found" });
  await removeThumbnail(previous.customThumbnailKey);
  res.json(videoThumbnail({ thumbnailKey: previous.thumbnailKey }));
});

const thumbnailBodyError: ErrorRequestHandler = (error, _req, res, next) => {
  if (error.type === "entity.too.large") return void res.status(413).json({ error: "thumbnail_too_large" });
  if (error.type === "encoding.unsupported") return void res.status(415).json({ error: "unsupported_thumbnail_type" });
  next(error);
};
videosRouter.use("/:id/thumbnail", thumbnailBodyError);

const renameBody = z.object({ title: z.string().trim().min(1).max(200) }).strict();

videosRouter.patch("/:id", async (req, res) => {
  if (!ObjectIdString.safeParse(req.params.id).success) return void res.status(404).json({ error: "not_found" });
  const body = renameBody.safeParse(req.body);
  if (!body.success) return void res.status(400).json({ error: "invalid_title" });

  const updated = await videos.findOneAndUpdate(
    { _id: new ObjectId(req.params.id), ownerId: res.locals.user.id, status: { $ne: "deleting" } },
    { $set: { title: body.data.title, updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  if (!updated) return void res.status(404).json({ error: "not_found" });
  res.set("Cache-Control", "private, no-store").json({ ...toDto(updated), ...shareDetails(updated) });
});

videosRouter.delete("/:id", async (req, res) => {
  if (!ObjectIdString.safeParse(req.params.id).success) return void res.status(404).json({ error: "not_found" });
  const _id = new ObjectId(req.params.id);
  const ownerId = res.locals.user.id;
  // Claim cleanup before the worker can start. A failed cleanup can be retried.
  const claim = await videos.updateOne(
    { _id, ownerId, status: { $ne: "processing" }, transcriptStatus: { $ne: "processing" } },
    { $set: { status: "deleting", updatedAt: new Date() } },
  );
  if (!claim.matchedCount) {
    const processing = await videos.findOne({ _id, ownerId }, { projection: { _id: 1 } });
    if (processing) return void res.status(409).json({ error: "still_processing" });
    return void res.status(404).json({ error: "not_found" });
  }

  const id = _id.toHexString();
  const Bucket = env.S3_BUCKET;
  const open = await uploads.findOne({ videoId: _id, status: "in_progress" });
  if (open) {
    try {
      await s3.send(new AbortMultipartUploadCommand({ Bucket, Key: open.s3Key, UploadId: open.s3UploadId }));
    } catch (error) {
      if (!(error instanceof Error && error.name === "NoSuchUpload")) throw error;
    }
  }

  for (const Prefix of [`originals/${id}/`, `hls/${id}/`]) {
    let token: string | undefined;
    do {
      const page = await s3.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken: token }));
      const objects = (page.Contents ?? []).map(({ Key }) => ({ Key }));
      if (objects.length) {
        const result = await s3.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: objects, Quiet: true } }));
        if (result.Errors?.length) throw new Error("S3 could not delete all video files");
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  await Promise.all([
    uploads.deleteMany({ videoId: _id }),
    chunks.deleteMany({ videoId: id }),
    watchProgress.deleteMany({ videoId: id }),
  ]);
  await videos.deleteOne({ _id, ownerId, status: "deleting" });
  res.json({ ok: true });
});
