import { Router, type IRouter } from "express";
import { asc } from "drizzle-orm";
import { db, usageDailyTable } from "@workspace/db";
import { requireAdmin } from "../middlewares/requireAdmin";
import { summarizeUsage, type UsageRow } from "../lib/usage/summarizeUsage";
import { utcDay } from "../lib/usage/usageHash";

const router: IRouter = Router();

/**
 * GET /api/product-insights/usage (admin)
 *
 * Answers "how many people actually used this?" with pseudonymous counts:
 *  - users    = distinct browser visitor ids that day
 *  - sessions = distinct per-tab session ids that day
 *  - requests = successful API requests
 *
 * No content, IP address, user agent, or user id is stored. A single person on
 * two browsers counts as two visitors; treat the number as a floor, not a
 * census. The query is intentionally unbounded because the table holds one row
 * per (day, visitor, session) and is tiny at this scale.
 */
router.get("/product-insights/usage", requireAdmin, async (_req, res) => {
  try {
    const rows = (await db
      .select({
        day: usageDailyTable.day,
        visitorHash: usageDailyTable.visitorHash,
        sessionHash: usageDailyTable.sessionHash,
        requests: usageDailyTable.requests,
      })
      .from(usageDailyTable)
      .orderBy(asc(usageDailyTable.day))) as UsageRow[];

    res.json({
      generatedAt: new Date().toISOString(),
      ...summarizeUsage(rows, utcDay()),
    });
  } catch {
    res.status(500).json({ error: "Could not load usage stats" });
  }
});

export default router;
