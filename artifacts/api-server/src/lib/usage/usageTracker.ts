import type { NextFunction, Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, usageDailyTable } from "@workspace/db";
import { logger } from "../logger";
import { hashUsageId, isTrackablePath, utcDay } from "./usageHash";

/**
 * Bump the daily counter for a (visitor, session) pair.
 *
 * The select-then-write shape keeps the code portable across databases and
 * test doubles. A concurrent double-insert loses to the unique index and is
 * swallowed: a missed increment is preferable to a failed request.
 */
async function recordUsage(visitorHash: string, sessionHash: string): Promise<void> {
  const day = utcDay();
  try {
    const [existing] = await db
      .select({ id: usageDailyTable.id, requests: usageDailyTable.requests })
      .from(usageDailyTable)
      .where(
        and(
          eq(usageDailyTable.day, day),
          eq(usageDailyTable.visitorHash, visitorHash),
          eq(usageDailyTable.sessionHash, sessionHash),
        ),
      )
      .limit(1);

    if (existing) {
      await db
        .update(usageDailyTable)
        .set({ requests: (existing.requests ?? 0) + 1, lastSeenAt: new Date() })
        .where(eq(usageDailyTable.id, existing.id));
      return;
    }

    await db.insert(usageDailyTable).values({
      day,
      visitorHash,
      sessionHash,
      requests: 1,
    });
  } catch (err) {
    // Usage counting is best-effort and must never break a request.
    logger.debug({ err }, "usage counter write failed");
  }
}

/**
 * Records a pseudonymous visit for successful API requests.
 *
 * Only a user-generated random visitor id and a per-tab session id are sent by
 * the client, and both are hashed before storage. Hitting `/api/healthz` from a
 * keep-alive does not affect the numbers.
 */
export function usageTracking(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "OPTIONS" || !isTrackablePath(req.path)) {
    next();
    return;
  }

  const visitorHash = hashUsageId(req.get("x-usage-visitor"));
  const sessionHash = hashUsageId(req.get("x-usage-session"));
  if (visitorHash && sessionHash) {
    res.on("finish", () => {
      if (res.statusCode < 500) {
        void recordUsage(visitorHash, sessionHash);
      }
    });
  }

  next();
}
