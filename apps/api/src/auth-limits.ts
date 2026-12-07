import { createHmac, randomUUID } from "node:crypto";
import { APIError } from "better-auth/api";
import { env } from "./env";
import { redis } from "./redis";

const MAX_ATTEMPTS = 3;
const LOCK_SECONDS = 3600;
const RESEND_SECONDS = 30;

function emailKey(scope: "login" | "verification", email: string) {
  const digest = createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(email.trim().toLowerCase())
    .digest("hex");
  return `auth:${scope}:${digest}`;
}

// Reserve a slot before checking a password so concurrent requests share the same budget.
const reserveLogin = `
local key = KEYS[1]
local failures = tonumber(redis.call("HGET", key, "failures") or "0")
local max = tonumber(ARGV[2])
if failures >= max then return redis.call("TTL", key) end
if redis.call("HLEN", key) - redis.call("HEXISTS", key, "failures") + failures >= max then
  return -1
end
redis.call("HSET", key, ARGV[1], 1)
redis.call("EXPIRE", key, ARGV[3])
return -2
`;

const finishLogin = `
local key = KEYS[1]
if redis.call("HDEL", key, ARGV[1]) == 0 then return 0 end
if ARGV[2] == "accepted" then
  redis.call("HDEL", key, "failures")
elseif ARGV[2] == "rejected" then
  local failures = redis.call("HINCRBY", key, "failures", 1)
  redis.call("EXPIRE", key, ARGV[4])
  if failures >= tonumber(ARGV[3]) then return tonumber(ARGV[4]) end
end
return 0
`;

export type LoginAttempt = { key: string; id: string };

function loginLocked(seconds: number) {
  return new APIError("TOO_MANY_REQUESTS", {
    code: "LOGIN_LOCKED",
    message: "Too many failed sign-in attempts. You can try again in one hour.",
    retryAfter: seconds,
  }, { "Retry-After": String(seconds), "Cache-Control": "no-store" });
}

export async function beginLogin(email: string): Promise<LoginAttempt> {
  const key = emailKey("login", email);
  const id = randomUUID();
  const result = Number(await redis.eval(reserveLogin, 1, key, id, MAX_ATTEMPTS, LOCK_SECONDS));
  if (result === -1) {
    throw new APIError("TOO_MANY_REQUESTS", {
      code: "LOGIN_IN_PROGRESS",
      message: "Other sign-in attempts are still processing. Try again shortly.",
    }, { "Retry-After": "1", "Cache-Control": "no-store" });
  }
  if (result >= 0) throw loginLocked(Math.max(1, result));
  return { key, id };
}

export async function endLogin(attempt: LoginAttempt, outcome: "accepted" | "rejected" | "other") {
  const retryAfter = Number(await redis.eval(
    finishLogin, 1, attempt.key, attempt.id, outcome, MAX_ATTEMPTS, LOCK_SECONDS,
  ));
  return retryAfter > 0 ? loginLocked(retryAfter) : undefined;
}

// Store the send counter and cooldown together. Blocked requests leave both deadlines intact.
const reserveVerification = `
local key = KEYS[1]
local count = tonumber(redis.call("GET", key) or "0")
local ttl = redis.call("PTTL", key)
local max = tonumber(ARGV[1])
local lock = tonumber(ARGV[2])
local cooldown = tonumber(ARGV[3])
if count >= max then return {0, math.max(1, math.ceil(ttl / 1000))} end
local wait = ttl - (lock - cooldown) * 1000
if count > 0 and wait > 0 then return {0, math.ceil(wait / 1000)} end
count = count + 1
redis.call("SET", key, count, "EX", lock)
if count == max then return {1, lock} end
return {1, cooldown}
`;

export async function beginVerification(email: string) {
  const [allowed, retryAfter] = await redis.eval(
    reserveVerification, 1, emailKey("verification", email),
    MAX_ATTEMPTS, LOCK_SECONDS, RESEND_SECONDS,
  ) as [number, number];
  return { allowed: allowed === 1, retryAfter };
}
