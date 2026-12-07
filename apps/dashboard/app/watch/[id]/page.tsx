"use client";
import { Suspense, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Player } from "@/components/Player";

type SharedVideo = { title: string; src: string; thumbnailUrl: string | null; watermark: boolean; secret: string };

function WatchVideo({ id, secret }: { id: string; secret: string }) {
  const [video, setVideo] = useState<SharedVideo | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw new Error("invalid_link");
        const response = await fetch(`/api/shared/${id}`, {
          headers: { Authorization: `Share ${secret}` }, credentials: "omit", cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("unavailable");
        const data = await response.json();
        if (!controller.signal.aborted) setVideo({ ...data, secret });
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [id, secret]);
  if (error) return <p role="alert" className="p-5">This video link is unavailable.</p>;
  if (!video) return <p className="p-5">Loading video…</p>;
  const embedded = window.self !== window.top;
  return (
    <main className={embedded ? "w-full" : "mx-auto my-auto w-full max-w-6xl px-4 py-6 sm:px-8"}>
      <h1 className={embedded ? "sr-only" : "mb-3 break-words text-xl font-semibold sm:mb-4 sm:text-2xl"}>{video.title}</h1>
      <Player embedded={embedded} src={video.src} videoId={id} poster={video.thumbnailUrl}
        shareSecret={video.secret} sharedWatermark={video.watermark} />
    </main>
  );
}

function WatchLink() {
  const { id } = useParams<{ id: string }>();
  const [secret, setSecret] = useState<string | null>(null);
  useEffect(() => {
    const readFragment = () => setSecret(window.location.hash.slice(1));
    readFragment();
    window.addEventListener("hashchange", readFragment);
    return () => window.removeEventListener("hashchange", readFragment);
  }, []);
  if (secret === null) return <p className="p-5">Loading video…</p>;
  return <WatchVideo key={id + secret} id={id} secret={secret} />;
}

export default function WatchPage() {
  return <Suspense><WatchLink /></Suspense>;
}
