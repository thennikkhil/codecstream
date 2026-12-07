import type { NextFunction, Request, Response } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { env } from '../env';
import { auth } from '../auth';

const dashboardOrigin = new URL(env.DASHBOARD_ORIGIN).origin;

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const origin = req.get("origin");
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)
    && (origin ? origin !== dashboardOrigin : req.get("sec-fetch-site") === "cross-site")) {
    return res.status(403).json({ error: "invalid_origin" });
  }

  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) return res.status(401).json({ error: 'unauthorized' });
  if (env.DEMO_EMAIL && session.user.email.toLowerCase() === env.DEMO_EMAIL.toLowerCase()) {
    return res.status(403).json({ error: 'demo_account_retired' });
  }
  res.locals.user = session.user;
  res.set("Cache-Control", "private, no-store");
  next();
}
