import Link from "next/link";
import { redirect } from "next/navigation";

export default function DemoPage() {
  const watchPath = process.env.DEMO_WATCH_PATH;
  if (watchPath && /^\/watch\/[a-f0-9]{24}#[A-Za-z0-9_-]{43}$/.test(watchPath)) {
    redirect(watchPath);
  }
  return (
    <main className="mx-auto w-full max-w-md p-6">
      <h1 className="text-2xl font-semibold">Video demo</h1>
      <p className="my-4">The demo video is currently unavailable.</p>
      <Link className="text-[#0E4E9F]" href="/login">Sign in to your library</Link>
    </main>
  );
}
