import { ObjectId } from "mongodb";
import { mongo, db } from "./db";
import { uploads } from "./collections";

const day = 24 * 60 * 60 * 1000;
const owners = db.collection<{ _id: string; revision: number }>("uploadQuotaOwners");
export const reservations = db.collection<{
  ownerId: string; expiresAt: Date; pendingUntil?: Date;
}>("uploadReservations");

export async function ensureQuotaIndexes() {
  await reservations.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await reservations.createIndex({ ownerId: 1, expiresAt: 1 });
}

// The per-owner write serializes admissions inside MongoDB, including across API instances.
export async function reserveUpload(ownerId: string, id: ObjectId, limits: { maxPerDay: number; maxActive: number }) {
  await owners.updateOne({ _id: ownerId }, { $setOnInsert: { revision: 0 } }, { upsert: true });
  return mongo.withSession(session => session.withTransaction(async () => {
    await owners.updateOne({ _id: ownerId }, { $inc: { revision: 1 } }, { session });
    const now = new Date();
    const today = await reservations.countDocuments({ ownerId, expiresAt: { $gt: now } }, { session });
    const legacy = await uploads.countDocuments({
      ownerId, quotaReserved: { $ne: true }, createdAt: { $gt: new Date(+now - day) },
    }, { session });
    if (today + legacy >= limits.maxPerDay) return "daily_upload_limit";
    const active = await uploads.countDocuments({ ownerId, status: "in_progress" }, { session });
    const pending = await reservations.countDocuments({ ownerId, pendingUntil: { $gt: now } }, { session });
    if (active + pending >= limits.maxActive) return "too_many_active_uploads";
    await reservations.insertOne({
      _id: id, ownerId, expiresAt: new Date(+now + day), pendingUntil: new Date(+now + 300_000),
    }, { session });
    return null;
  }));
}
