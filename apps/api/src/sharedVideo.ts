import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ObjectId } from "mongodb";
import { ObjectIdString } from "@codecstream/shared";
import { videos, type VideoDoc } from "./collections";
import { env } from "./env";

const shareKey = Buffer.from(env.KEY_ENCRYPTION_SECRET, "base64");
const shareLifetimeMs = 30 * 24 * 60 * 60 * 1000;

export function newShare(now: Date): NonNullable<VideoDoc["share"]> {
  return { nonce: randomBytes(32).toString("base64url"), expiresAt: new Date(now.getTime() + shareLifetimeMs) };
}

export function shareDetails(video: Pick<VideoDoc, "_id" | "share" | "shareSecret">) {
  if (!video.share) return { shareSecret: video.shareSecret ?? null, shareExpiresAt: null };
  const { nonce, expiresAt } = video.share;
  const shareSecret = expiresAt > new Date()
    ? createHmac("sha256", shareKey)
      .update(`codecstream:share:v1:${video._id.toHexString()}:${nonce}:${expiresAt.toISOString()}`)
      .digest("base64url")
    : null;
  return { shareSecret, shareExpiresAt: expiresAt };
}

// The watch URL keeps this bearer secret in its fragment. Only the viewer sends it to the API.
export async function sharedVideo(id: string, authorization: string | undefined) {
  const secret = /^Share ([A-Za-z0-9_-]{43})$/.exec(authorization ?? "")?.[1];
  if (!secret || !ObjectIdString.safeParse(id).success) return null;
  const video = await videos.findOne({ _id: new ObjectId(id), status: "ready" });
  if (!video) return null;
  const expected = shareDetails(video).shareSecret;
  if (!expected) return null;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(secret);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes) ? video : null;
}
