import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, isAPIError, sendVerificationEmailFn } from "better-auth/api";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { isValidPassword, PASSWORD_POLICY_MESSAGE } from "@codecstream/shared";
import { db } from "./db";
import { sendEmail } from "./email";
import { env } from "./env";
import { beginLogin, beginVerification, endLogin, type LoginAttempt } from "./auth-limits";

const verificationRetryHeader = "X-Verification-Retry-After";

export const auth = betterAuth({
  database: mongodbAdapter(db),
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: [env.DASHBOARD_ORIGIN],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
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

      const email = ctx.body?.email;
      if (typeof email !== "string") return;
      if (ctx.path === "/sign-in/email") {
        const loginAttempt = await beginLogin(email);
        return { context: { context: { loginAttempt } } };
      }
      if (ctx.path === "/send-verification-email") {
        const { allowed, retryAfter } = await beginVerification(email);
        if (!allowed) {
          throw new APIError("TOO_MANY_REQUESTS", {
            code: "VERIFICATION_RATE_LIMITED",
            message: "Please wait before requesting another verification email.",
            retryAfter,
          }, { "Retry-After": String(retryAfter), "Cache-Control": "no-store" });
        }
        ctx.setHeader(verificationRetryHeader, String(retryAfter));
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      const result = ctx.context.returned;
      const code = isAPIError(result) ? result.body?.code : undefined;
      if (ctx.path === "/sign-in/email") {
        const { loginAttempt } = ctx.context as typeof ctx.context & { loginAttempt?: LoginAttempt };
        if (loginAttempt) {
          const invalid = code === "INVALID_EMAIL_OR_PASSWORD" || code === "INVALID_EMAIL";
          const accepted = !isAPIError(result) || code === "EMAIL_NOT_VERIFIED";
          const lock = await endLogin(loginAttempt, invalid ? "rejected" : accepted ? "accepted" : "other");
          if (lock) {
            // The original sign-in error carries its own HTTP status.
            if (ctx.request) return Response.json(lock.body, { status: lock.statusCode, headers: lock.headers });
            throw lock;
          }
          if (invalid) {
            throw new APIError("UNAUTHORIZED", {
              code: "INVALID_EMAIL_OR_PASSWORD",
              message: "Invalid email or password.",
            });
          }
        }
      }

      const signedUp = ctx.path === "/sign-up/email" && !isAPIError(result);
      const unverified = ctx.path === "/sign-in/email" && code === "EMAIL_NOT_VERIFIED";
      if (!signedUp && !unverified) return;

      const email = ctx.body.email.toLowerCase();
      const signupResult = signedUp ? result as { user?: { id: string } } : undefined;
      try {
        const { allowed, retryAfter } = await beginVerification(email);
        ctx.setHeader(verificationRetryHeader, String(retryAfter));
        if (!allowed) return;
        const account = await ctx.context.internalAdapter.findUserByEmail(email);
        // Duplicate signups return a synthetic user to protect account privacy.
        if (account && !account.user.emailVerified && (!signedUp || signupResult?.user?.id === account.user.id)) {
          await sendVerificationEmailFn(ctx, account.user);
        }
      } catch {
        ctx.context.logger.error("Unable to request an automatic verification email.");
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
    // Automatic sends run in the after hook so they share the explicit resend budget.
    sendOnSignUp: false,
    sendOnSignIn: false,
    autoSignInAfterVerification: true,
    expiresIn: 60 * 60,
    sendVerificationEmail: async ({ user, url }) => {
      void sendEmail({ to: user.email, subject: "Verify your CodecStream email", heading: "Confirm your email", body: "Welcome to CodecStream. Confirm your email address to finish creating your account.", button: "Verify email", url });
    },
  },
});
