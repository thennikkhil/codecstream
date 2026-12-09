import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";
import { toNodeHandler } from "better-auth/node";
import { env } from "./env";
import { guestEmail, guestPassword } from "./guest";
import { auth } from "./auth";
import { ensureIndexes } from "./collections";
import { requireAuth } from "./middleware/requireAuth";
import { uploadsRouter } from "./routes/uploads";
import { videosRouter } from "./routes/videos";
import { keysRouter } from "./routes/keys";
import { startUploadRecovery } from "./queue";
import { aiRouter } from "./routes/ai";
import { playbackRouter } from "./routes/playback";

import { ensureQuotaIndexes } from "./uploadQuota";

await ensureIndexes();
await ensureQuotaIndexes();

const app = express();
app.set("trust proxy", 1); // we sit behind a reverse proxy once deployed

app.use(
  cors({
    origin: env.DASHBOARD_ORIGIN,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  }),
);

// Must come BEFORE express.json(), or auth requests hang.
app.all("/api/auth/*splat", toNodeHandler(auth));
app.use(express.json());

app.get("/health", (_req, res) => res.json({ ok: true }));

app.get("/me", requireAuth, (_req, res) => {
  const { id, email, name } = res.locals.user;
  res.json({ id, email, name });
});

const limiter = (limit: number) =>
  rateLimit({ windowMs: 60_000, limit, standardHeaders: true, legacyHeaders: false });

app.post("/guest-login", limiter(10), async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (req.get("origin") !== new URL(env.DASHBOARD_ORIGIN).origin) {
    return res.sendStatus(403);
  }
  const password = guestPassword();
  if (!password) return res.status(503).json({ error: "Guest access is unavailable." });

  const result = await auth.handler(new Request(new URL("/api/auth/sign-in/email", env.BETTER_AUTH_URL), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: env.DASHBOARD_ORIGIN },
    body: JSON.stringify({ email: guestEmail, password, rememberMe: false }),
  }));
  for (const cookie of result.headers.getSetCookie()) res.append("Set-Cookie", cookie);
  if (!result.ok) return res.status(result.status).json({ error: result.status === 429
    ? "Too many guest sign-in attempts. Try again in a minute." : "Guest access is unavailable." });
  return res.sendStatus(204);
});

app.use(limiter(300), playbackRouter);
app.use(limiter(120), aiRouter);
app.use("/uploads", limiter(300), uploadsRouter);
app.use("/videos", limiter(300), videosRouter);
app.use("/keys", limiter(60), keysRouter);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "internal_error" });
});

app.listen(env.PORT, () => console.log(`API listening on :${env.PORT}`));
startUploadRecovery();
