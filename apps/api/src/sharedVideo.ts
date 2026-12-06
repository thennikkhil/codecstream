import { ObjectId } from "mongodb";
import { ObjectIdString } from "@codecstream/shared";
import { videos } from "./collections";

// The watch URL keeps this bearer secret in its fragment. Only the viewer sends it to the API.
export async function sharedVideo(id: string, authorization: string | undefined) {
  const secret = /^Share ([A-Za-z0-9_-]{43})$/.exec(authorization ?? "")?.[1];
  if (!secret || !ObjectIdString.safeParse(id).success) return null;
  return videos.findOne({ _id: new ObjectId(id), shareSecret: secret, status: "ready" });
}
