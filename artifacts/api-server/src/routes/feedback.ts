import { Router, type IRouter } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db, answerFeedbackTable, conversationsTable } from "@workspace/db";
import { requireAuth, type AuthRequest } from "../middlewares/requireAuth";
import { requireAdmin } from "../middlewares/requireAdmin";

const router: IRouter = Router();

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_NOTE_LENGTH = 1000;
const MAX_MESSAGE_ID_LENGTH = 200;

interface FeedbackInput {
  conversationId: string;
  messageId: string;
  rating: "up" | "down";
  note: string | null;
}

/**
 * Explicit validation instead of a schema dependency: this route accepts a
 * tiny, fixed payload and must reject anything else without echoing it back.
 */
function parseFeedbackBody(body: unknown): FeedbackInput | null {
  if (!body || typeof body !== "object") return null;
  const input = body as Record<string, unknown>;

  const conversationId = input.conversationId;
  const messageId = input.messageId;
  const rating = input.rating;
  const rawNote = input.note;

  if (typeof conversationId !== "string" || !UUID_PATTERN.test(conversationId)) return null;
  if (
    typeof messageId !== "string" ||
    messageId.length === 0 ||
    messageId.length > MAX_MESSAGE_ID_LENGTH
  ) {
    return null;
  }
  if (rating !== "up" && rating !== "down") return null;

  let note: string | null = null;
  if (rawNote !== undefined && rawNote !== null) {
    if (typeof rawNote !== "string") return null;
    const trimmed = rawNote.trim();
    if (trimmed.length > MAX_NOTE_LENGTH) return null;
    note = trimmed.length > 0 ? trimmed : null;
  }

  return { conversationId, messageId, rating, note };
}

/**
 * POST /api/feedback
 *
 * Stores one vote per user per answer. Re-submitting updates the existing row,
 * so a user can change their mind (or add a note after a thumbs-down).
 */
router.post("/feedback", requireAuth, async (req: AuthRequest, res) => {
  const input = parseFeedbackBody(req.body);
  if (!input) {
    res.status(400).json({ error: "Invalid feedback payload" });
    return;
  }

  try {
    const [conversation] = await db
      .select({ id: conversationsTable.id })
      .from(conversationsTable)
      .where(
        and(
          eq(conversationsTable.id, input.conversationId),
          eq(conversationsTable.userId, req.userId),
        ),
      )
      .limit(1);

    if (!conversation) {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }

    const [existing] = await db
      .select({ id: answerFeedbackTable.id })
      .from(answerFeedbackTable)
      .where(
        and(
          eq(answerFeedbackTable.userId, req.userId),
          eq(answerFeedbackTable.messageId, input.messageId),
        ),
      )
      .limit(1);

    if (existing) {
      await db
        .update(answerFeedbackTable)
        .set({
          rating: input.rating,
          note: input.note,
          conversationId: input.conversationId,
          updatedAt: new Date(),
        })
        .where(eq(answerFeedbackTable.id, existing.id));

      res.json({ ok: true, id: existing.id, rating: input.rating });
      return;
    }

    const [inserted] = await db
      .insert(answerFeedbackTable)
      .values({
        userId: req.userId,
        conversationId: input.conversationId,
        messageId: input.messageId,
        rating: input.rating,
        note: input.note,
      })
      .returning({ id: answerFeedbackTable.id });

    res.status(201).json({ ok: true, id: inserted?.id, rating: input.rating });
  } catch {
    res.status(500).json({ error: "Could not save feedback" });
  }
});

/**
 * GET /api/feedback?conversationId=...
 *
 * Returns the signed-in user's own votes so the chat UI can restore the
 * selected thumbs after a reload. Notes are included because they belong to
 * the same user.
 */
router.get("/feedback", requireAuth, async (req: AuthRequest, res) => {
  const conversationId = req.query.conversationId;
  if (typeof conversationId !== "string" || !UUID_PATTERN.test(conversationId)) {
    res.status(400).json({ error: "conversationId is required" });
    return;
  }

  try {
    const rows = await db
      .select({
        messageId: answerFeedbackTable.messageId,
        rating: answerFeedbackTable.rating,
        note: answerFeedbackTable.note,
        updatedAt: answerFeedbackTable.updatedAt,
      })
      .from(answerFeedbackTable)
      .where(
        and(
          eq(answerFeedbackTable.userId, req.userId),
          eq(answerFeedbackTable.conversationId, conversationId),
        ),
      );

    res.json({ feedback: rows });
  } catch {
    res.status(500).json({ error: "Could not load feedback" });
  }
});

/**
 * GET /api/feedback/summary (admin)
 *
 * Aggregate signal for the admin dashboard. Bounded to the most recent 2,000
 * votes, which is far beyond what 10-50 users will generate during calibration.
 */
router.get("/feedback/summary", requireAdmin, async (_req, res) => {
  try {
    const rows = await db
      .select({
        id: answerFeedbackTable.id,
        conversationId: answerFeedbackTable.conversationId,
        messageId: answerFeedbackTable.messageId,
        rating: answerFeedbackTable.rating,
        note: answerFeedbackTable.note,
        createdAt: answerFeedbackTable.createdAt,
        updatedAt: answerFeedbackTable.updatedAt,
      })
      .from(answerFeedbackTable)
      .orderBy(desc(answerFeedbackTable.createdAt))
      .limit(2000);

    let up = 0;
    let down = 0;
    const notes: typeof rows = [];
    for (const row of rows) {
      if (row.rating === "up") up += 1;
      else if (row.rating === "down") down += 1;
      if (row.note) notes.push(row);
    }

    const total = up + down;
    res.json({
      totals: {
        up,
        down,
        total,
        helpfulRate: total > 0 ? up / total : null,
      },
      recent: rows.slice(0, 100),
      recentNotes: notes.slice(0, 50),
    });
  } catch {
    res.status(500).json({ error: "Could not load feedback summary" });
  }
});

export default router;
