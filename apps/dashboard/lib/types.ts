export type VideoStatus = "uploading" | "uploaded" | "processing" | "ready" | "failed" | "deleting";

export interface VideoDto {
  id: string;
  title: string;
  status: VideoStatus;
  progress: number;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  createdAt: string;
  error: string | null;
  settings: { watermark: boolean; deviceLimit: boolean };
  renditions: { name: string; height: number; width: number }[];
  thumbnailUrl: string | null;
  hasCustomThumbnail: boolean;
  playbackUrl: string | null;
  shareSecret?: string | null;
  shareExpiresAt?: string | null;
}

export const isBusy = (s: VideoStatus) => s === "uploading" || s === "uploaded" || s === "processing";

export function fmtBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(0, Math.round(bytes / 1024))} KB`;
}

export function fmtDuration(sec: number | null) {
  if (sec == null) return "";
  const m = Math.floor(Math.round(sec) / 60);
  const s = Math.round(sec) % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function statusBadge(v: Pick<VideoDto, "status" | "progress">) {
  switch (v.status) {
    case "uploading":
      return { text: "Uploading", cls: "bg-blue-600" };
    case "uploaded":
      return { text: "Queued", cls: "bg-amber-600" };
    case "processing":
      return { text: `Processing ${v.progress}%`, cls: "bg-blue-600" };
    case "ready":
      return { text: "Ready", cls: "bg-green-600" };
    case "deleting":
      return { text: "Deleting", cls: "bg-gray-600" };
    case "failed":
      return { text: "Failed", cls: "bg-red-600" };
  }
}
