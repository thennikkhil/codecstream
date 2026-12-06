import "dotenv/config";
import { z } from "zod";

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

const schema = z.object({
  PORT: z.coerce.number().default(4000),
  DASHBOARD_ORIGIN: z.string().url(),
  MONGODB_URI: z.string().min(1),
  REDIS_URL: z.string().min(1),
  AWS_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.string().url(),
  OWNER_EMAIL: z.preprocess(emptyToUndefined, z.string().optional()),
  DEMO_EMAIL: z.preprocess(emptyToUndefined, z.string().optional()),
  RESEND_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  EMAIL_FROM: z.string().default("CodecStream <onboarding@resend.dev>"),

  // 32 random bytes, base64. Must match the worker's value.
  KEY_ENCRYPTION_SECRET: z
    .string()
    .refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64 (openssl rand -base64 32)"),
  // CloudFront domain that serves hls/*; leave unset until the distribution exists.
  CDN_BASE_URL: z.preprocess(
    emptyToUndefined,
    z.string().url().transform((v) => v.replace(/\/$/, "")).optional(),
  ),
}).superRefine((config, ctx) => {
  if (process.env.NODE_ENV !== "production") return;

  if (!config.RESEND_API_KEY) {
    ctx.addIssue({
      code: "custom",
      path: ["RESEND_API_KEY"],
      message: "is required in production to send account emails",
    });
  }
  if (!process.env.EMAIL_FROM?.trim()) {
    ctx.addIssue({
      code: "custom",
      path: ["EMAIL_FROM"],
      message: "must be explicitly configured in production",
    });
  }
  for (const key of ["DASHBOARD_ORIGIN", "BETTER_AUTH_URL"] as const) {
    if (new URL(config[key]).protocol !== "https:") {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: "must use HTTPS in production",
      });
    }
  }
});

export const env = schema.parse(process.env);
