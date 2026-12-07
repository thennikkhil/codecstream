"use client";

import { useRef, useState } from "react";
import { MAX_THUMBNAIL_BYTES, THUMBNAIL_TYPES } from "@codecstream/shared";
import { api, ApiError } from "@/lib/api";
import type { VideoDto } from "@/lib/types";

type Thumbnail = Pick<VideoDto, "thumbnailUrl" | "hasCustomThumbnail">;

export function ThumbnailSettings({ video, onChange }: {
  video: Pick<VideoDto, "id" | "thumbnailUrl" | "hasCustomThumbnail">;
  onChange: (thumbnail: Thumbnail) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function save(file?: File) {
    if (saving) return;
    setError("");
    setMessage("");
    if (file && !THUMBNAIL_TYPES.some(type => type === file.type)) {
      setError("Choose a JPG, PNG, or WebP image.");
      return;
    }
    if (file && file.size > MAX_THUMBNAIL_BYTES) {
      setError("Choose an image that is 4 MiB or smaller.");
      return;
    }

    setSaving(true);
    try {
      const thumbnail = await api<Thumbnail>(file ? "PUT" : "DELETE", `/videos/${video.id}/thumbnail`, file);
      onChange(thumbnail);
      setMessage(file ? "Thumbnail updated." : "Generated thumbnail restored.");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 413) {
        setError("Choose an image that is 4 MiB or smaller.");
      } else if (caught instanceof ApiError && (caught.status === 400 || caught.status === 415)) {
        setError("Choose a valid JPG, PNG, or WebP image up to 20 megapixels.");
      } else {
        setError("Could not update the thumbnail. Try again.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mb-6 rounded-2xl border border-[#D7E4F6] bg-[#FAFBFE] p-5">
      <h2 className="font-semibold">Thumbnail</h2>
      {video.thumbnailUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- URLs come from the API's configured CDN.
        <img src={video.thumbnailUrl} alt="Current video thumbnail" className="mt-3 aspect-video w-full rounded-lg object-cover" />
      ) : null}
      <p className="mt-3 text-xs text-[#4A5874]">JPG, PNG, or WebP up to 4 MiB.</p>
      <input
        ref={picker}
        type="file"
        accept={THUMBNAIL_TYPES.join(",")}
        hidden
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void save(file);
        }}
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={saving} onClick={() => picker.current?.click()}
          className="rounded-lg border border-[#D7E4F6] px-3 py-2 text-sm disabled:opacity-50">
          {video.hasCustomThumbnail ? "Change thumbnail" : "Upload thumbnail"}
        </button>
        {video.hasCustomThumbnail ? (
          <button type="button" disabled={saving} onClick={() => void save()}
            className="px-1 py-2 text-sm text-[#0E4E9F] disabled:opacity-50">
            Use generated thumbnail
          </button>
        ) : null}
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-[#80514c]">{error}</p> : null}
      <p role="status" className="mt-2 text-sm text-[#4A5874]">{saving ? "Updating thumbnail…" : message}</p>
    </section>
  );
}
