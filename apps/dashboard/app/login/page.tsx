"use client";

import { Suspense, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { isValidPassword, PASSWORD_POLICY_MESSAGE } from "@codecstream/shared";
import { Brand } from "@/components/DashboardShell";
import { authClient } from "@/lib/auth-client";

type Deadline = { email: string; until: number };

function formatWait(seconds: number) {
  if (seconds >= 3600) return "1 hour";
  if (seconds >= 60) {
    const minutes = Math.ceil(seconds / 60);
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

export default function LoginPage() {
  return (
    <Suspense fallback={<main className="min-h-screen bg-[#EAF4FE]" />}>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const passwordReset = searchParams.get("reset") === "1";
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [email, setEmail] = useState("");
  const [verification, setVerification] = useState<Deadline>();
  const [loginLock, setLoginLock] = useState<Deadline>();
  const [now, setNow] = useState(0);
  const normalizedEmail = email.trim().toLowerCase();
  const showVerification = verification?.email === normalizedEmail;
  const verificationUntil = showVerification ? verification.until : 0;
  const loginUntil = mode === "signin" && loginLock?.email === normalizedEmail ? loginLock.until : 0;
  const verificationWait = Math.max(0, Math.ceil((verificationUntil - now) / 1000));
  const loginWait = Math.max(0, Math.ceil((loginUntil - now) / 1000));
  const busy = isSubmitting || isResending;
  const timerRunning = verificationWait > 0 || loginWait > 0;

  useEffect(() => {
    if (!timerRunning) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [timerRunning]);

  async function resendVerification() {
    if (busy || !showVerification || verificationWait) return;
    setError("");
    setNotice("");
    setIsResending(true);
    try {
      let retryAfter = 0;
      const result = await authClient.sendVerificationEmail({
        email: normalizedEmail,
        callbackURL: `${window.location.origin}/dashboard`,
      }, {
        onResponse({ response }) {
          retryAfter = Number(response.headers.get("X-Verification-Retry-After")
            ?? response.headers.get("Retry-After")
            ?? response.headers.get("X-Retry-After"));
        },
      });

      const requestedAt = Date.now();
      setNow(requestedAt);
      if (retryAfter > 0) setVerification({ email: normalizedEmail, until: requestedAt + retryAfter * 1000 });
      if (!result.error) {
        setNotice("If your account still needs verification, check your inbox for a link.");
      } else if (!retryAfter) {
        setError(result.error.message ?? "Unable to request a verification email.");
      }
    } catch {
      setError("Unable to request a verification email. Try again shortly.");
    } finally {
      setIsResending(false);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loginWait) return;
    setError("");
    setNotice("");
    setIsSubmitting(true);

    const formData = new FormData(event.currentTarget);
    const password = String(formData.get("password"));
    if (mode === "signup" && !isValidPassword(password)) {
      setError(PASSWORD_POLICY_MESSAGE);
      setIsSubmitting(false);
      return;
    }

    try {
      let verificationRetry = 0;
      let signInRetry = 0;
      const fetchOptions = {
        onResponse({ response }: { response: Response }) {
          verificationRetry = Number(response.headers.get("X-Verification-Retry-After"));
          signInRetry = Number(response.headers.get("Retry-After"));
        },
      };
      const result =
        mode === "signup"
          ? await authClient.signUp.email({
              email: normalizedEmail,
              password,
              name: normalizedEmail.split("@")[0],
              callbackURL: `${window.location.origin}/dashboard`,
            }, fetchOptions)
          : await authClient.signIn.email({
              email: normalizedEmail,
              password,
              callbackURL: `${window.location.origin}/dashboard`,
            }, fetchOptions);

      const requestedAt = Date.now();
      setNow(requestedAt);

      if (result.error) {
        if (mode === "signin" && result.error.code === "LOGIN_LOCKED" && signInRetry > 0) {
          setLoginLock({ email: normalizedEmail, until: requestedAt + signInRetry * 1000 });
          return;
        }
        if (mode === "signin" && result.error.code === "EMAIL_NOT_VERIFIED") {
          setVerification({ email: normalizedEmail, until: requestedAt + verificationRetry * 1000 });
          setNotice("Verify your email before signing in. Check your inbox for a link.");
          return;
        }
        setError(result.error.message ?? "Something went wrong");
        return;
      }

      if (mode === "signup") {
        setVerification({ email: normalizedEmail, until: requestedAt + verificationRetry * 1000 });
        setNotice("Check your inbox for a verification link, then sign in.");
      } else {
        router.push("/dashboard");
      }
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to connect to the API",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  function toggleMode() {
    setError("");
    setNotice("");
    setMode((currentMode) =>
      currentMode === "signin" ? "signup" : "signin",
    );
  }

  return (
    <main className="grid min-h-screen bg-[#EAF4FE] lg:grid-cols-[1fr_0.88fr]">
      <section className="flex min-h-screen flex-col px-6 py-6 sm:px-12 lg:px-16">
        <Brand />
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-16">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#0E4E9F]">
            {mode === "signin" ? "Welcome back" : "Create your workspace"}
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-[-0.04em] text-[#0B1022]">
            {mode === "signin" ? "Sign in to CodecStream." : "Start protecting your videos."}
          </h1>
          <p className="mt-2 text-sm leading-6 text-[#4A5874]">
            {mode === "signin"
              ? "Enter your details to access your video library."
              : "Create an account with your work email."}
          </p>
          <form onSubmit={onSubmit} className="mt-8 space-y-5">
            <label htmlFor="email" className="block text-sm font-medium text-[#0B1022]">
              Email address
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setNow(Date.now());
                  setError("");
                  setNotice("");
                }}
                disabled={busy}
                required
                placeholder="you@company.com"
                className="mt-2 h-12 w-full rounded-xl border border-[#D7E4F6] bg-[#FAFBFE] px-4 text-sm outline-none placeholder:text-[#8994a9] focus:border-[#0E4E9F] focus:ring-4 focus:ring-[#D8EAFD]"
              />
            </label>
            <label htmlFor="password" className="block text-sm font-medium text-[#0B1022]">
              Password
              <input
                id="password"
                name="password"
                type="password"
                autoComplete={
                  mode === "signin" ? "current-password" : "new-password"
                }
                minLength={mode === "signup" ? 8 : undefined}
                required
                placeholder={
                  mode === "signin" ? "Enter your password" : "Create a strong password"
                }
                className="mt-2 h-12 w-full rounded-xl border border-[#D7E4F6] bg-[#FAFBFE] px-4 text-sm outline-none placeholder:text-[#8994a9] focus:border-[#0E4E9F] focus:ring-4 focus:ring-[#D8EAFD]"
              />
            </label>
            {mode === "signup" && (
              <p className="-mt-3 text-xs leading-5 text-[#4A5874]">
                Use 8+ characters with uppercase and lowercase letters, a
                number, and a special character. No underscores or commas.
              </p>
            )}
            {mode === "signin" && (
              <div className="-mt-2 text-right">
                <Link href="/forgot-password" className="text-sm font-medium text-[#0E4E9F] hover:underline">
                  Forgot password?
                </Link>
              </div>
            )}
            {(notice || passwordReset) && (
              <p role="status" className="rounded-xl border border-[#D7E4F6] bg-[#FAFBFE] px-4 py-3 text-sm text-[#315577]">
                {notice || "Password updated. Sign in with your new password."}
              </p>
            )}
            {error && (
              <p role="alert" className="rounded-xl border border-[#ead8d5] bg-[#faf1f0] px-4 py-3 text-sm text-[#80514c]">
                {error}
              </p>
            )}
            {loginWait > 0 && (
              <p role="alert" className="rounded-xl border border-[#ead8d5] bg-[#faf1f0] px-4 py-3 text-sm text-[#80514c]">
                Too many failed sign-in attempts. Try again in {formatWait(loginWait)}.
              </p>
            )}
            <button
              type="submit"
              disabled={busy || loginWait > 0}
              className="h-12 w-full rounded-xl bg-[#0E4E9F] px-4 text-sm font-medium text-white shadow-sm hover:bg-[#0b4288] disabled:cursor-wait disabled:opacity-60"
            >
              {isSubmitting
                ? "Please wait..."
                : mode === "signin"
                  ? "Sign in"
                  : "Create account"}
            </button>
            {showVerification && (
              <div className="space-y-2 text-center">
                <button
                  type="button"
                  onClick={resendVerification}
                  disabled={busy || verificationWait > 0}
                  className="text-sm font-semibold text-[#0E4E9F] hover:underline disabled:opacity-60 disabled:no-underline"
                >
                  {isResending ? "Requesting link..." : "Resend verification email"}
                </button>
                {verificationWait > 0 && (
                  <p className="text-sm text-[#4A5874]">Available in {formatWait(verificationWait)}.</p>
                )}
              </div>
            )}
          </form>
          <p className="mt-7 text-center text-sm text-[#4A5874]">
            {mode === "signin" ? "New to CodecStream?" : "Already have an account?"}{" "}
            <button type="button" onClick={toggleMode} disabled={busy} className="font-semibold text-[#0E4E9F] hover:underline">
              {mode === "signin" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </div>
        <p className="text-xs text-[#4A5874]">
          Private video, thoughtfully protected.
        </p>
      </section>
      <aside className="relative hidden overflow-hidden bg-[#0E4E9F] p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div aria-hidden="true" className="absolute -right-40 -top-32 h-[500px] w-[500px] rounded-full bg-[#D8EAFD]/20 blur-3xl" />
        <p className="relative ml-auto rounded-full border border-white/15 px-3 py-1.5 text-xs text-[#D8EAFD]">
          Secure video infrastructure
        </p>
        <div className="relative max-w-lg">
          <div className="mb-7 grid h-12 w-12 place-items-center rounded-2xl bg-white/10 text-[#D8EAFD]">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-6 w-6">
              <path d="M12 3 19 6v5c0 4.5-2.7 8-7 10-4.3-2-7-5.5-7-10V6l7-3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
              <path d="m9 12 2 2 4-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <h2 className="text-[31px] font-medium leading-[1.28] tracking-[-0.035em]">
            Your content deserves a calmer, more considered home.
          </h2>
          <p className="mt-5 max-w-md text-sm leading-6 text-[#D8EAFD]">
            Upload, organize, and securely play your videos with the controls your team needs.
          </p>
        </div>
        <div className="relative grid grid-cols-3 gap-3">
          {[
            ["Resumable", "Large uploads"],
            ["Protected", "Video playback"],
            ["In control", "Security settings"],
          ].map(([value, label]) => (
            <div key={label} className="border-t border-white/15 pt-4">
              <p className="font-semibold">{value}</p>
              <p className="mt-1 text-[11px] text-[#D8EAFD]">{label}</p>
            </div>
          ))}
        </div>
      </aside>
    </main>
  );
}
