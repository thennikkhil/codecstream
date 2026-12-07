import { createHmac } from "node:crypto";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { isValidPassword, PASSWORD_POLICY_MESSAGE } from "@codecstream/shared";
import { db } from "./db";
import { sendEmail } from "./email";
import { env } from "./env";
import { redis } from "./redis";

import { guestEmail } from "./guest";

const emailLimits = {
  "/sign-in/email": { max: 10, windowSec: 60 },
  "/request-password-reset": { max: 5, windowSec: 600 },
  "/send-verification-email": { max: 5, windowSec: 600 },
} as const;

const countAttempt = `
  local count = redis.call("INCR", KEYS[1])
  if count == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end
  return {count, redis.call("TTL", KEYS[1])}
`;

export const auth = betterAuth({
  database: mongodbAdapter(db),
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: [env.DASHBOARD_ORIGIN],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const guestAddress = typeof ctx.body?.email === "string" && ctx.body.email.trim().toLowerCase() === guestEmail;
      if (guestAddress && ["/sign-up/email", "/request-password-reset"].includes(ctx.path)) {
        throw new APIError("FORBIDDEN", { message: "This address is reserved for guest access." });
      }
      if (["/change-password", "/change-email", "/update-user", "/revoke-sessions", "/revoke-other-sessions", "/revoke-session"].includes(ctx.path)) {
        const session = await getSessionFromCtx(ctx);
        if (session?.user.email === guestEmail) {
          throw new APIError("FORBIDDEN", { message: "Shared guest account settings are locked." });
        }
      }
      // Count attempts per email independently of the proxy's IP rate limiting.
      const limit = emailLimits[ctx.path as keyof typeof emailLimits];
      const email = ctx.body?.email;
      if (ctx.request && limit && typeof email === "string") {
        const digest = createHmac("sha256", env.BETTER_AUTH_SECRET)
          .update("codecstream:auth-email:").update(email.trim().toLowerCase()).digest("hex");
        const [attempts, retryAfter] = await redis.eval(
          countAttempt, 1, `auth-email:${ctx.path}:${digest}`, limit.windowSec,
        ) as [number, number];
        if (attempts > limit.max) {
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many attempts. Try again later." }, {
            "Retry-After": String(Math.max(1, retryAfter)),
          });
        }
      }

      const password =
        ctx.path === "/sign-up/email"
          ? ctx.body.password
          : ctx.path === "/reset-password" || ctx.path === "/change-password"
            ? ctx.body.newPassword
            : undefined;

      if (typeof password === "string" && !isValidPassword(password)) {
        throw new APIError("BAD_REQUEST", {
          code: "PASSWORD_POLICY_VIOLATION",
          message: PASSWORD_POLICY_MESSAGE,
        });
      }
    }),
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    requireEmailVerification: true,
    revokeSessionsOnPasswordReset: true,
    resetPasswordTokenExpiresIn: 60 * 60,
    // Not awaited on purpose: response time must not reveal whether the account exists.
    sendResetPassword: async ({ user, url }) => {
      void sendEmail({ to: user.email, subject: "Reset your CodecStream password", heading: "Reset your password", body: "We got a request to reset your password. This link works for one hour. If it was not you, ignore this email.", button: "Choose a new password", url });
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    expiresIn: 60 * 60,
    sendVerificationEmail: async ({ user, url }) => {
      void sendEmail({ to: user.email, subject: "Verify your CodecStream email", heading: "Confirm your email", body: "Welcome to CodecStream. Confirm your email address to finish creating your account.", button: "Verify email", url });
    },
  },
});
