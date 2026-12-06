import { auth } from "../src/auth";
import { db, mongo } from "../src/db";

if (process.env.NODE_ENV === "production") {
  throw new Error("demo seeding is disabled in production");
}
const email = process.env.DEMO_EMAIL;
const password = process.env.DEMO_PASSWORD;
if (!email || !password) throw new Error("set DEMO_EMAIL (in .env) and DEMO_PASSWORD (inline)");

try {
  const existingUser = await db.collection("user").findOne({ email }, { projection: { _id: 1 } });
  if (existingUser) {
    throw new Error("refusing to alter an existing account; choose a new demo email");
  }

  await auth.api.signUpEmail({ body: { email, password, name: "Demo" } });
  const result = await db.collection("user").updateOne(
    { email, emailVerified: { $ne: true } },
    { $set: { emailVerified: true } },
  );
  if (result.matchedCount !== 1) {
    throw new Error("new demo account was not found or was already verified after signup");
  }
  console.log("new demo account created and marked verified");
} finally {
  await mongo.close();
}
