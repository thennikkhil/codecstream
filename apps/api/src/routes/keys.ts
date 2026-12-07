import { sharedVideo } from "../sharedVideo";
import { Router } from "express";
import { ObjectId } from "mongodb";
import { ObjectIdString } from "@codecstream/shared";
import { decryptKey } from "../crypto";
import { settingsOf, videos, type VideoDoc } from "../collections";
import { verifyPlaybackToken } from "../playbackToken";
import { activeDevice } from "../redis";

export const keysRouter = Router();

function encryptedKey(video: VideoDoc | null, rendition: unknown) {
  if (rendition === undefined) return video?.keyEnc; // Original per-video key format.
  return video?.renditions?.find(r => r.name === rendition)?.keyEnc;
}

keysRouter.get("/:videoId", async (req, res) => {
  const deny = (status: number, error: string) => void res.status(status).json({ error });
  const authorization = req.get("authorization");
  if (authorization?.startsWith("Share ")) {
    const video = await sharedVideo(String(req.params.videoId), authorization);
    const key = encryptedKey(video, req.query.rendition);
    if (!key) return deny(404, "unavailable");
    res.set({ "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store" });
    return void res.send(decryptKey(key));
  }
  const bearer = /^Bearer (.+)$/.exec(req.get("authorization") ?? "")?.[1];
  if (!bearer) return deny(401, "token_required");
  let claims;
  try {
    claims = await verifyPlaybackToken(bearer);
  } catch {
    return deny(401, "token_invalid_or_expired");
  }
  const id = String(req.params.videoId);
  if (claims.videoId !== id || !ObjectIdString.safeParse(id).success) return deny(403, "wrong_video");

  const v = await videos.findOne({ _id: new ObjectId(id), ownerId: claims.userId, status: "ready" });
  const key = encryptedKey(v, req.query.rendition);
  if (!v || !key) return deny(404, "not_found");
  if (settingsOf(v).deviceLimit && (await activeDevice(claims.userId, id)) !== claims.deviceId) {
    return deny(403, "device_not_active");
  }
  res.set({ "Content-Type": "application/octet-stream", "Cache-Control": "no-store" });
  res.send(decryptKey(key));
});
