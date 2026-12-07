import { auth } from "../src/auth";
import { mongo } from "../src/db";
import { guestEmail } from "../src/guest";
import { redis } from "../src/redis";
import { limitsFor } from "../src/limits";
import { env } from "../src/env";

try {
  const password = process.env.GUEST_PASSWORD;
  if (!password) throw new Error("Set GUEST_PASSWORD on the API.");
  if (limitsFor(guestEmail).maxBytes !== 200 * 1024 * 1024 || env.DEMO_EMAIL?.toLowerCase() === guestEmail) {
    throw new Error("The guest must be a regular active user.");
  }
  const context = await auth.$context;
  const adapter = context.internalAdapter;
  const existing = await adapter.findUserByEmail(guestEmail, { includeAccounts: true });
  if (existing) {
    const hash = existing.accounts.find(account => account.providerId === "credential")?.password;
    if (!hash || !await context.password.verify({ hash, password })) {
      throw new Error("An existing account uses this email with different credentials.");
    }
    if (!existing.user.emailVerified) await adapter.updateUser(existing.user.id, { emailVerified: true });
  } else {
    const hash = await context.password.hash(password);
    const user = await adapter.createUser({ email: guestEmail, name: "Guest", emailVerified: false }, { method: "email-password" });
    try {
      await adapter.linkAccount({ accountId: user.id, userId: user.id, providerId: "credential", password: hash });
    } catch (error) {
      await adapter.deleteUser(user.id);
      throw error;
    }
    await adapter.updateUser(user.id, { emailVerified: true });
  }
  console.log("Verified guest account ready with a 200 MiB per-file limit.");
} finally {
  redis.disconnect();
  await mongo.close();
}
