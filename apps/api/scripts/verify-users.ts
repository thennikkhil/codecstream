import { z } from "zod";
import { db, mongo } from "../src/db";

const args = process.argv.slice(2);
const confirmProduction = args.includes("--confirm-production");
const emails = args.filter((arg) => arg !== "--confirm-production");

if (emails.length === 0 || emails.some((email) => !z.email().safeParse(email).success)) {
  throw new Error(
    "provide one or more reviewed email addresses: tsx scripts/verify-users.ts user@example.com [user2@example.com]",
  );
}
if (process.env.NODE_ENV === "production" && !confirmProduction) {
  throw new Error("add --confirm-production to verify explicitly listed accounts in production");
}

try {
  const result = await db.collection("user").updateMany(
    { email: { $in: emails }, emailVerified: { $ne: true } },
    { $set: { emailVerified: true } },
  );
  console.log(`marked ${result.modifiedCount} of ${emails.length} listed account(s) as verified`);
} finally {
  await mongo.close();
}
