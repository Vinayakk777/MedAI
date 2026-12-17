import {
  pgTable,
  text,
  uuid,
  varchar,
  timestamp,
  integer,
  date,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";

/**
 * Per-answer feedback collected from the chat UI (thumbs up/down + optional note).
 *
 * Deliberately stores no answer text and no question text: `messageId` is a
 * pointer, and the note is whatever the user chose to type.
 */
export const answerFeedbackTable = pgTable("answer_feedback", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull(),
  conversationId: uuid("conversation_id").notNull(),
  messageId: text("message_id").notNull(),
  rating: varchar("rating", { length: 16 }).notNull(), // up | down
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  // One vote per user per answer; re-voting updates in place.
  userMessageIdx: uniqueIndex("answer_feedback_user_message_idx").on(t.userId, t.messageId),
  conversationIdx: index("answer_feedback_conversation_idx").on(t.conversationId),
  createdIdx: index("answer_feedback_created_idx").on(t.createdAt),
}));

/**
 * Pseudonymous daily usage counters.
 *
 * `visitorHash` and `sessionHash` are HMACs of client-generated random IDs with
 * a server-side salt. No IP address, user agent, user id, or content is stored,
 * so this answers "how many people used it?" without building a profile.
 */
export const usageDailyTable = pgTable("usage_daily", {
  id: uuid("id").primaryKey().defaultRandom(),
  day: date("day", { mode: "string" }).notNull(), // UTC YYYY-MM-DD
  visitorHash: text("visitor_hash").notNull(),
  sessionHash: text("session_hash").notNull(),
  requests: integer("requests").notNull().default(1),
  firstSeenAt: timestamp("first_seen_at").defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
}, (t) => ({
  dayVisitorSessionIdx: uniqueIndex("usage_daily_day_visitor_session_idx").on(
    t.day,
    t.visitorHash,
    t.sessionHash,
  ),
  dayIdx: index("usage_daily_day_idx").on(t.day),
}));

export const insertAnswerFeedbackSchema = createInsertSchema(answerFeedbackTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export const selectAnswerFeedbackSchema = createSelectSchema(answerFeedbackTable);

export type InsertAnswerFeedback = z.infer<typeof insertAnswerFeedbackSchema>;
export type AnswerFeedback = typeof answerFeedbackTable.$inferSelect;
export type UsageDaily = typeof usageDailyTable.$inferSelect;
