import sharp from "sharp";
import type { VideoDoc } from "./collections";
import { env } from "./env";

export function videoThumbnail(video: Pick<VideoDoc, "thumbnailKey" | "customThumbnailKey">) {
  const key = video.customThumbnailKey ?? video.thumbnailKey;
  return {
    thumbnailUrl: env.CDN_BASE_URL && key ? `${env.CDN_BASE_URL}/${key}` : null,
    hasCustomThumbnail: Boolean(video.customThumbnailKey),
  };
}

export async function encodeThumbnail(input: Buffer, contentType: string) {
  const matchesType = (
    (contentType === "image/jpeg" && input.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) ||
    (contentType === "image/png" && input.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (contentType === "image/webp" && input.toString("ascii", 0, 4) === "RIFF" && input.toString("ascii", 8, 12) === "WEBP")
  );
  if (!matchesType) return null;

  try {
    return await sharp(input, { limitInputPixels: 20_000_000 })
      .autoOrient()
      .resize({ width: 1280, height: 720, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#0b1022" })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    return null;
  }
}
