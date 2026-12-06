import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { isValidPassword, PASSWORD_POLICY_MESSAGE } from "@codecstream/shared";
import { db } from "./db";
import { sendEmail } from "./email";
import { env } from "./env";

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
