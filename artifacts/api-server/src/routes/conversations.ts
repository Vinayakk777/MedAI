import { Router, type IRouter } from "express";
import path from "path";
import fs from "fs";
import { db } from "@workspace/db";
import {
  conversationsTable,
  messagesTable,
  safetyEvaluationsTable,
  chatAttachmentsTable,
  chatAttachmentPagesTable,
  type ChatAttachment,
  type ChatAttachmentPage,
  type MessageAttachment,
} from "@workspace/db";
import { eq, and, desc, inArray, isNull, gte, sql } from "drizzle-orm";
import { requireAuth, type AuthRequest } from "../middlewares/requireAuth";
import { IMAGE_ANALYSIS_SYSTEM_PROMPT } from "../lib/imageGuidance";
import { analyzeSymptoms } from "../lib/symptomEngine";
import { generateAssessment } from "../lib/assessmentEngine";
import { generateFollowUpQuestions } from "../lib/followUpEngine";
import { validateAssessment } from "../lib/validationEngine";
import { assessConfidence } from "../lib/confidenceEngine";
import { evaluateEscalation } from "../lib/escalationEngine";
import { generateClinicalSummary } from "../lib/summaryEngine";
import { generateSelfCarePlan } from "../lib/selfCareEngine";
import { generateOTCGuidance } from "../lib/otcEngine";
import { generateRemedyPlan } from "../lib/remedyEngine";
import { generateRecoveryPlan } from "../lib/recoveryEngine";
import { generatePreventionPlan } from "../lib/preventionEngine";
import { calculateHealthRiskScore } from "../lib/riskEngine";
import { generateCareRecommendation } from "../lib/triageEngine";
import { recommendLabTests } from "../lib/labEngine";
import { generateReport, generateReportSummary } from "../lib/reportEngine";
import { healthReportsTable } from "@workspace/db";
import {
  extractMedicalMemory,
  saveMedicalMemory,
  getRelevantMemories,
  formatMemoriesForPrompt,
} from "../lib/memoryEngine";
import { getRagEngine } from "../lib/rag/ragEngine";
import { buildCitationFooter } from "../lib/rag/citationFooter";
import {
  createInitialState,
  buildSystemPrompt,
  getEffectiveDDx,
  type ConsultationState,
} from "../lib/orchestrator";
import { SafetyFramework } from "../lib/safety/framework";
import {
  classifyQueryRisk,
  classifyQueryScope,
  buildHighRiskPrefix,
  buildInsufficientInfoResponse,
  OFF_TOPIC_REFUSAL_MESSAGE,
} from "../lib/safety/queryClassifier";
import {
  sanitizeUntrustedEvidence,
  wrapUntrustedEvidence,
} from "../lib/safety/untrustedEvidence";
import { applyResponseGate, SAFE_FALLBACK_MESSAGE } from "../lib/safety/responseGate";
import type { CitationEvidence } from "../lib/rag/types";
import {
  llm,
  getModelConfig,
  isProviderCapacityError,
  type StructuredGenerationErrorDetail,
} from "../lib/llm";
import {
  ANSWER_CONTRACT_NAME,
  ANSWER_JSON_SCHEMA,
  STRUCTURED_ANSWER_INSTRUCTIONS,
  buildEvidenceRefBlock,
  parseAnswerContract,
  resolveAnswerContract,
} from "../lib/structured-response/answerContract";
import { AnalyticsCollector } from "../lib/observability/analyticsCollector";
import { ProviderComparator } from "../lib/observability/providerComparator";
import {
  ATTACHMENT_EVIDENCE_INSTRUCTIONS,
  UNREADABLE_ATTACHMENT_MESSAGE,
  buildAttachmentEvidence,
  buildAttachmentQuestionFallback,
  buildUnreadableAttachmentsNotice,
  isDocumentReference,
} from "../lib/chat-attachments/evidence";
import { resolveStoredPath } from "../lib/storage/paths";

const MAX_ATTACHMENTS_PER_MESSAGE = 6;
// How many previously uploaded documents a follow-up question can refer back to.
const MAX_RECALLED_PDF_DOCUMENTS = 3;
// An upload whose send never completed leaves the attachment unlinked. Only
// recently created orphans are treated as "the document the user just uploaded".
const ORPHANED_ATTACHMENT_MAX_AGE_MS = 2 * 60 * 60 * 1000;
// Long histories add tokens to every request. Conversations remain complete in
// the UI; only the model context is windowed.
const MAX_HISTORY_MESSAGES_FOR_MODEL = 12;
// Attachments written before the PDF rollout used a flat directory with a bare
// filename as the storage key.
const LEGACY_CHAT_IMAGE_DIR = path.join(process.cwd(), "uploads", "chat-images");

// The configured vision model accepts at most three images per request. The UI
// allows up to six attachments, so any images beyond the first three are
// described in a separate vision call and passed to the answer as text.
const MAX_VISION_IMAGES_PER_REQUEST = 3;
const EXTRA_IMAGE_ANALYSIS_SYSTEM_PROMPT = `You are inspecting additional images attached to a medical chat message.
Transcribe all visible text, numbers, labels, units, and relevant visual details accurately. Do not diagnose or invent values. If an image is unreadable or not medical, say so plainly.`;
const EXTRA_IMAGE_JSON_SCHEMA = {
  type: "object",
  properties: {
    observations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          imageIndex: { type: "integer" },
          description: { type: "string" },
        },
        required: ["imageIndex", "description"],
        additionalProperties: false,
      },
    },
  },
  required: ["observations"],
  additionalProperties: false,
};

const SAFE_GENERATION_ERROR =
  "The assistant could not generate a response right now. Please try again or consult a healthcare professional.";

function safetyTimeoutMs(): number {
  const raw = Number(process.env.SAFETY_EVALUATION_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 10_000;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Structured safety telemetry. Deliberately excludes user query text, model
 * output, credentials, and authentication identifiers.
 */
function logSafetyOutcome(req: any, outcome: Record<string, unknown>): void {
  const entry = { event: "safety_outcome", ...outcome };
  const logger = req?.log;
  if (logger?.info) {
    logger.info(entry, "safety outcome");
  } else {
    console.info(JSON.stringify(entry));
  }
}

/**
 * Emit validated text in SSE-sized pieces. The event shape is unchanged from
 * the original streaming contract; only the timing is different (after the
 * safety gate rather than token-by-token).
 */
function splitForSse(text: string, maxLength = 180): string[] {
  if (!text) return [];
  if (text.length <= maxLength) return [text];

  const chunks: string[] = [];
  let rest = text;
  while (rest.length > maxLength) {
    let cut = rest.lastIndexOf(" ", maxLength);
    if (cut < maxLength / 2) cut = maxLength;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function generateTitle(content: string): string {
  const words = content.trim().split(/\s+/).slice(0, 6).join(" ");
  return words.length < content.trim().length ? `${words}…` : words;
}

type VisionPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

function resolveAttachmentFile(storageKey: string): string | null {
  const direct = resolveStoredPath(storageKey);
  if (direct && fs.existsSync(direct)) return direct;
  if (!storageKey.includes("/") && !storageKey.includes("\\")) {
    const legacy = path.join(LEGACY_CHAT_IMAGE_DIR, storageKey);
    if (fs.existsSync(legacy)) return legacy;
  }
  return null;
}

function loadImageEntries(
  attachments: ChatAttachment[],
): { attachment: ChatAttachment; part: VisionPart }[] {
  const entries: { attachment: ChatAttachment; part: VisionPart }[] = [];
  for (const att of attachments) {
    if (att.kind === "pdf" || !att.mimeType.startsWith("image/")) continue;
    try {
      const filePath = resolveAttachmentFile(att.storageKey);
      if (!filePath) continue;
      const buf = fs.readFileSync(filePath);
      if (buf.length === 0) continue;
      entries.push({
        attachment: att,
        part: {
          type: "image_url",
          image_url: { url: `data:${att.mimeType};base64,${buf.toString("base64")}` },
        },
      });
    } catch (err) {
      console.error("[conversations] failed to load image for prompt:", err);
    }
  }
  return entries;
}

/**
 * Describes images beyond the vision model's per-request limit. Returns a
 * prompt block with the observations, or null when none could be produced.
 */
async function describeAdditionalImages(
  entries: { attachment: ChatAttachment; part: VisionPart }[],
): Promise<string | null> {
  if (entries.length === 0) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const content: VisionPart[] = [
      {
        type: "text",
        text: `Describe the following ${entries.length} images in order. Use imageIndex ${entries
          .map((_, index) => index + 1)
          .join(", ")}.`,
      },
      ...entries.map((entry) => entry.part),
    ];
    const result = await withTimeout(
      llm.generateStructured({
        systemPrompt: EXTRA_IMAGE_ANALYSIS_SYSTEM_PROMPT,
        messages: [{ role: "user", content }],
        model: getModelConfig().visionModel,
        schemaName: "extra_image_observations",
        jsonSchema: EXTRA_IMAGE_JSON_SCHEMA,
        mode: "json_object",
        signal: controller.signal,
      }),
      30_000,
      "extra_image_analysis",
    );
    const observations = (result.data as { observations?: unknown } | null)?.observations;
    if (result.error || !Array.isArray(observations)) {
      console.error(
        "[conversations] additional image analysis failed:",
        result.error ?? "invalid_payload",
      );
      return null;
    }
    const lines: string[] = [];
    for (const observation of observations) {
      if (!observation || typeof observation !== "object") continue;
      const index = Number((observation as { imageIndex?: unknown }).imageIndex);
      const description = (observation as { description?: unknown }).description;
      if (
        !Number.isInteger(index) ||
        index < 1 ||
        index > entries.length ||
        typeof description !== "string" ||
        !description.trim()
      ) {
        continue;
      }
      const entry = entries[index - 1];
      lines.push(`Image ${index} (${entry.attachment.name}): ${description.trim()}`);
    }
    if (lines.length === 0) return null;
    return `[The user attached more images than can be shown to the vision model directly. Observations from the remaining images:\n${lines.join("\n")}]`;
  } catch (err) {
    console.error("[conversations] additional image analysis threw:", err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function toMessageAttachment(att: ChatAttachment): MessageAttachment {
  const isPdf = att.kind === "pdf" || att.mimeType === "application/pdf";
  return {
    id: att.id,
    type: isPdf ? "document" : "image",
    url: `/api/images/${att.id}`,
    mimeType: att.mimeType,
    name: att.name,
    size: att.size ?? undefined,
    width: att.width ?? undefined,
    height: att.height ?? undefined,
    pageCount: att.pageCount ?? undefined,
    extractionStatus: att.extractionStatus ?? undefined,
  };
}

const router: IRouter = Router();

router.get("/conversations", requireAuth, async (req, res) => {
  const { userId } = req as AuthRequest;
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 100);
    const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);

    const rows = await db
      .select()
      .from(conversationsTable)
      .where(eq(conversationsTable.userId, userId))
      .orderBy(desc(conversationsTable.updatedAt))
      .limit(limit)
      .offset(offset);

    const [{ value: total }] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(conversationsTable)
      .where(eq(conversationsTable.userId, userId));

    res.json(rows);
  } catch (err) {
    (req as any).log.error({ err }, "list conversations failed");
    res.status(500).json({ error: "Failed to fetch conversations" });
  }
});

router.post("/conversations", requireAuth, async (req, res) => {
  const { userId } = req as AuthRequest;
  const { title = "New Conversation" } = req.body as { title?: string };
  try {
    const [row] = await db
      .insert(conversationsTable)
      .values({ userId, title })
      .returning();
    res.status(201).json(row);
  } catch (err) {
    (req as any).log.error({ err }, "create conversation failed");
    res.status(500).json({ error: "Failed to create conversation" });
  }
});

router.get("/conversations/:id", requireAuth, async (req, res) => {
  const { userId } = req as AuthRequest;
  const id = req.params.id as string;
  try {
    const [conv] = await db
      .select()
      .from(conversationsTable)
      .where(and(eq(conversationsTable.id, id), eq(conversationsTable.userId, userId)));
    if (!conv) {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }
    const msgs = await db
      .select()
      .from(messagesTable)
      .where(eq(messagesTable.conversationId, id))
      .orderBy(messagesTable.createdAt);
    res.json({ ...conv, messages: msgs });
  } catch (err) {
    (req as any).log.error({ err }, "get conversation failed");
    res.status(500).json({ error: "Failed to fetch conversation" });
  }
});

router.delete("/conversations/:id", requireAuth, async (req, res) => {
  const { userId } = req as AuthRequest;
  const id = req.params.id as string;
  try {
    const deleted = await db
      .delete(conversationsTable)
      .where(and(eq(conversationsTable.id, id), eq(conversationsTable.userId, userId)))
      .returning();
    if (deleted.length === 0) {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }
    res.status(204).send();
  } catch (err) {
    (req as any).log.error({ err }, "delete conversation failed");
    res.status(500).json({ error: "Failed to delete conversation" });
  }
});

router.patch("/conversations/:id", requireAuth, async (req, res) => {
  const { userId } = req as AuthRequest;
  const id = req.params.id as string;
  const { title } = req.body as { title: string };
  try {
    const [updated] = await db
      .update(conversationsTable)
      .set({ title })
      .where(and(eq(conversationsTable.id, id), eq(conversationsTable.userId, userId)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }
    res.json(updated);
  } catch (err) {
    (req as any).log.error({ err }, "rename conversation failed");
    res.status(500).json({ error: "Failed to update conversation" });
  }
});

router.post("/conversations/:id/messages", requireAuth, async (req, res) => {
  const { userId } = req as AuthRequest;
  const id = req.params.id as string;
  const body = (req.body ?? {}) as {
    content?: string;
    attachments?: { id: string }[] | string[];
  };
  const content = (body.content ?? "").trim();
  const attachmentIds = (
    Array.isArray(body.attachments)
      ? body.attachments
          .map((a) => (typeof a === "string" ? a : a?.id))
          .filter((v): v is string => typeof v === "string" && v.length > 0)
      : []
  ).slice(0, MAX_ATTACHMENTS_PER_MESSAGE);

  if (!content && attachmentIds.length === 0) {
    res.status(400).json({ error: "message content or an attachment is required" });
    return;
  }
  if (!llm.primary) {
    res.status(503).json({ error: "No LLM providers configured (set GROQ_API_KEY or OPENAI_API_KEY)" });
    return;
  }

  // Validate attachment ownership BEFORE any AI work runs.
  let userAttachments: ChatAttachment[] = [];
  if (attachmentIds.length > 0) {
    userAttachments = await db
      .select()
      .from(chatAttachmentsTable)
      .where(
        and(
          inArray(chatAttachmentsTable.id, attachmentIds),
          eq(chatAttachmentsTable.userId, userId),
        ),
      );
    if (userAttachments.length !== attachmentIds.length) {
      res.status(400).json({ error: "One or more attachments are invalid or unauthorized" });
      return;
    }
  }
  const hasAttachments = userAttachments.length > 0;
  const imageAttachments = userAttachments.filter((a) => a.kind !== "pdf");
  const pdfAttachments = userAttachments.filter((a) => a.kind === "pdf");
  const hasImages = imageAttachments.length > 0;

  /** Capture the delivery-gate outcome for observability telemetry. */
  let deliveryGateReason = "";

  try {
    const [conv] = await db
      .select()
      .from(conversationsTable)
      .where(and(eq(conversationsTable.id, id), eq(conversationsTable.userId, userId)));
    if (!conv) {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }

    // Load full conversation history for context
    const history = await db
      .select()
      .from(messagesTable)
      .where(eq(messagesTable.conversationId, id))
      .orderBy(messagesTable.createdAt);

    // Page-level text for PDF attachments. The attachment ids were already
    // verified to belong to this user above, so this cannot read another
    // user's document. Failures degrade to "unreadable", never to an error.
    //
    // Attachments are linked to the message they were sent with, so a follow-up
    // such as "explain the PDF I uploaded" arrives with no attachment ids. When
    // the message reads like a document reference, fall back to the most recent
    // PDFs already attached to this conversation, then to this user's recent
    // orphaned uploads (an upload whose send failed is unlinked again).
    let recalledPdfs: ChatAttachment[] = [];
    if (
      pdfAttachments.length === 0 &&
      isDocumentReference(content)
    ) {
      try {
        recalledPdfs = await db
          .select()
          .from(chatAttachmentsTable)
          .where(
            and(
              eq(chatAttachmentsTable.conversationId, id),
              eq(chatAttachmentsTable.kind, "pdf"),
            ),
          )
          .orderBy(desc(chatAttachmentsTable.createdAt))
          .limit(MAX_RECALLED_PDF_DOCUMENTS);
      } catch (err) {
        console.error("[conversations] failed to recall conversation documents:", err);
      }

      if (recalledPdfs.length === 0) {
        try {
          recalledPdfs = await db
            .select()
            .from(chatAttachmentsTable)
            .where(
              and(
                eq(chatAttachmentsTable.userId, userId),
                eq(chatAttachmentsTable.kind, "pdf"),
                isNull(chatAttachmentsTable.conversationId),
                gte(
                  chatAttachmentsTable.createdAt,
                  new Date(Date.now() - ORPHANED_ATTACHMENT_MAX_AGE_MS),
                ),
              ),
            )
            .orderBy(desc(chatAttachmentsTable.createdAt))
            .limit(MAX_RECALLED_PDF_DOCUMENTS);
        } catch (err) {
          console.error("[conversations] failed to recall orphaned documents:", err);
        }
      }
    }

    // Documents whose extracted text is put in the prompt. Current-message
    // attachments always win; recalled ones only fill the gap.
    const evidencePdfs = pdfAttachments.length > 0 ? pdfAttachments : recalledPdfs;
    const usingRecalledDocuments = pdfAttachments.length === 0 && evidencePdfs.length > 0;

    let attachmentPages: ChatAttachmentPage[] = [];
    if (evidencePdfs.length > 0) {
      try {
        attachmentPages = await db
          .select()
          .from(chatAttachmentPagesTable)
          .where(
            inArray(
              chatAttachmentPagesTable.attachmentId,
              evidencePdfs.map((attachment) => attachment.id),
            ),
          )
          .orderBy(chatAttachmentPagesTable.pageNumber);
      } catch (err) {
        console.error("[conversations] failed to load attachment pages:", err);
      }
    }

    const attachmentEvidence = buildAttachmentEvidence(
      evidencePdfs.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        kind: attachment.kind,
        extractionStatus: attachment.extractionStatus,
      })),
      attachmentPages.map((page) => ({
        attachmentId: page.attachmentId,
        pageNumber: page.pageNumber,
        text: page.text,
        extractionMethod: page.extractionMethod,
      })),
    );

    // Diagnostic (no document text): distinguishes "no attachment reached the
    // server" from "attachment reached the server but produced no usable text".
    if (evidencePdfs.length > 0 && !attachmentEvidence.evidenceBlock) {
      logSafetyOutcome(req, {
        stage: "attachment_retrieval",
        action: "empty",
        reason: "no_readable_text",
        documentCount: evidencePdfs.length,
        recalled: usingRecalledDocuments,
        extractionStatuses: evidencePdfs.map(
          (attachment) => attachment.extractionStatus ?? "unknown",
        ),
        pageRows: attachmentPages.length,
        extractedChars: attachmentPages.reduce(
          (total, page) => total + (page.text?.length ?? 0),
          0,
        ),
      });
    }

    const effectiveQuestion =
      content ||
      (pdfAttachments.length > 0
        ? buildAttachmentQuestionFallback(pdfAttachments.map((attachment) => attachment.name))
        : "");

    // Persist user message
    const [userMessage] = await db
      .insert(messagesTable)
      .values({
        conversationId: id,
        role: "user",
        content:
          content ||
          (hasAttachments
            ? imageAttachments.length > 0
              ? "Sent an image"
              : "Attached a document"
            : ""),
        attachments: hasAttachments ? userAttachments.map(toMessageAttachment) : [],
      })
      .returning();

    // Link attachments to this message + conversation (ownership already verified).
    if (hasAttachments) {
      await db
        .update(chatAttachmentsTable)
        .set({ messageId: userMessage.id, conversationId: id })
        .where(inArray(chatAttachmentsTable.id, attachmentIds));
    }

    // Initialize orchestration state
    const state: ConsultationState = createInitialState(
      effectiveQuestion || (hasAttachments ? "[Image message]" : ""),
      history.map((m) => ({ role: m.role, content: m.content })),
    );

    // ── Pipeline: Step 0 — Lightweight Risk Classification ──
    // Runs BEFORE any LLM calls (<5ms). Categorizes query risk to enable
    // early short-circuiting for emergencies and appropriate routing.
    // See lib/safety/queryClassifier.ts for design rationale.
    const riskClassification = content ? classifyQueryRisk(content) : null;
    if (riskClassification) {
      console.log(
        `[conversations] risk classification: ${riskClassification.riskLevel} ` +
        `(${riskClassification.matchedPatterns.join(", ") || "no patterns"})`
      );
    }

    // Emergency short-circuit: if the classifier detects an emergency,
    // skip all LLM calls and return a safety message immediately.
    // This costs <5ms and ensures the user gets safety guidance instantly.
    if (riskClassification?.shouldShortCircuit) {
      const emergencyResponse = riskClassification.shortCircuitMessage ?? "Please seek immediate medical attention.";

      // Still persist the user message and the AI response for record-keeping
      const [aiMessage] = await db
        .insert(messagesTable)
        .values({
          conversationId: id,
          role: "assistant",
          content: emergencyResponse,
        })
        .returning();

      // Send the emergency response via SSE
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
      res.write(`data: ${JSON.stringify({ content: emergencyResponse })}\n\n`);
      res.write(`data: ${JSON.stringify({ done: true, userMessage, aiMessage })}\n\n`);
      res.end();

      console.log(`[conversations] emergency short-circuit (${riskClassification.reason})`);
      return;
    }

    // Insufficient info: provide a clarifying response instead of guessing.
    // This avoids wasting LLM compute on a query we can't safely answer.
    if (riskClassification?.riskLevel === "insufficient" && content) {
      const insufficientResponse = buildInsufficientInfoResponse(content);

      const [aiMessage] = await db
        .insert(messagesTable)
        .values({
          conversationId: id,
          role: "assistant",
          content: insufficientResponse,
        })
        .returning();

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
      res.write(`data: ${JSON.stringify({ content: insufficientResponse })}\n\n`);
      res.write(`data: ${JSON.stringify({ done: true, userMessage, aiMessage })}\n\n`);
      res.end();

      console.log(`[conversations] insufficient info short-circuit`);
      return;
    }

    // Medical scope gate: deterministic refusal for non-medical requests.
    // Runs after emergency/insufficient safety checks and never blocks messages
    // that carry an attachment or refer to an uploaded document, since those
    // are in scope even when the caption text is generic ("describe this").
    const scopeClassification = content ? classifyQueryScope(content) : null;
    const isDocumentScopedMessage = hasAttachments || evidencePdfs.length > 0;
    if (scopeClassification?.shouldRefuse && !isDocumentScopedMessage) {
      const refusalResponse =
        scopeClassification.refusalMessage ?? OFF_TOPIC_REFUSAL_MESSAGE;

      const [aiMessage] = await db
        .insert(messagesTable)
        .values({
          conversationId: id,
          role: "assistant",
          content: refusalResponse,
        })
        .returning();

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
      res.write(`data: ${JSON.stringify({ content: refusalResponse })}\n\n`);
      res.write(`data: ${JSON.stringify({ done: true, userMessage, aiMessage })}\n\n`);
      res.end();

      console.log(
        `[conversations] off-topic short-circuit (${scopeClassification.reason ?? "out_of_scope"})`,
      );
      return;
    }

    // ── Pipeline: Step 1 — Symptom Analysis ──
    if (content) {
      try {
        state.symptomAnalysis = await analyzeSymptoms(
          history.map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
          content,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[conversations] symptom analysis failed:", msg);
      }
    } else {
      state.symptomAnalysis = null;
    }

    // ── Pipeline: Step 2 — Escalation Engine ──
    if (state.symptomAnalysis && state.symptomAnalysis.allSymptoms.length > 0) {
      try {
        state.escalation = await evaluateEscalation(
          state.symptomAnalysis,
          history.map((m) => ({ role: m.role, content: m.content })),
          content,
        );
        if (state.escalation) {
          console.log(`[conversations] escalation: ${state.escalation.escalationLevel} (${state.escalation.redFlags.length} red flags)`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[conversations] escalation evaluation failed:", msg);
      }
    }

    // Determine effective emergency state
    const isEmergency = state.escalation?.isEmergency ?? state.symptomAnalysis?.isEmergency ?? false;
    const hasRedFlags = (state.escalation?.redFlags.length ?? state.symptomAnalysis?.emergencyFlags.length ?? 0) > 0;

    // ── Pipeline: Step 2b — RAG medical evidence retrieval (BEFORE stream) ──
    // RAG evidence must be available when building the system prompt so the LLM
    // can synthesize retrieved medical literature into its response.
    let ragCitations: CitationEvidence[] = [];
    let ragOutcome: "answered" | "insufficient_evidence" | undefined;
    let ragNoEvidenceMessage = "";
    if (
      !isEmergency &&
      content &&
      scopeClassification?.scope !== "greeting"
    ) {
      try {
        const ragEngine = getRagEngine();

        // Primary: symptom + clinical context (most relevant for retrieval)
        const primaryParts: string[] = [];
        if (state.symptomAnalysis?.primarySymptom?.normalized) {
          primaryParts.push(state.symptomAnalysis.primarySymptom.normalized);
        }
        if (state.symptomAnalysis?.clinicalProfile) {
          const cp = state.symptomAnalysis.clinicalProfile;
          const profileParts = [
            cp.age ? `age ${cp.age}` : "",
            cp.gender ?? "",
            ...(cp.medicalHistory ?? []),
            ...(cp.currentMedications ?? []),
          ].filter(Boolean);
          if (profileParts.length > 0) {
            primaryParts.push(profileParts.join(" "));
          }
        }

        const symptomQuery = primaryParts.filter(Boolean).join(" ").trim();

        // General questions ("what is a normal resting heart rate?") rarely
        // produce a symptom analysis, and the old code then skipped retrieval
        // entirely, so those answers had no citations. Fall back to the user's
        // own question to keep the evidence pipeline (and the source list)
        // active for every substantive medical question.
        const isSymptomQuery = symptomQuery.length > 10;
        const queryText = isSymptomQuery ? symptomQuery : content.trim();

        if (queryText.length > 10) {
          const {
            evidenceBlock,
            citations,
            outcome,
            topEvidenceScore,
            noEvidenceMessage,
          } = await ragEngine.formatEvidenceForPrompt({
            text: queryText,
            userId,
            pipelineStage: isSymptomQuery ? "diagnosis" : "general",
            useCache: true,
          });
          ragOutcome = outcome;
          ragNoEvidenceMessage = noEvidenceMessage;

          // Retrieved documents are untrusted input. Neutralize instruction-like
          // fragments before they can reach the model, and mark the boundary.
          const sanitized = sanitizeUntrustedEvidence(evidenceBlock);
          state.ragEvidence = wrapUntrustedEvidence(sanitized.text);
          ragCitations = citations;

          logSafetyOutcome(req, {
            stage: "retrieval",
            action: sanitized.injectionDetected ? "sanitized" : "accepted",
            reason: sanitized.injectionDetected
              ? "prompt_injection_in_retrieved_evidence"
              : "evidence_retrieved",
            redactions: sanitized.redactions,
            citationCount: citations.length,
            retrievalOutcome: outcome,
            topEvidenceScore,
          });
        }
      } catch (err) {
        logSafetyOutcome(req, {
          stage: "retrieval",
          action: "error",
          reason: "rag_retrieval_error",
          errorName: err instanceof Error ? err.name : "UnknownError",
          // Safe diagnostic: provider/config errors only, never query text.
          errorMessage: (err instanceof Error ? err.message : String(err)).slice(0, 300),
        });
      }
    }

    // Attachment evidence is request-scoped: it is never written to the shared
    // vector store, so it cannot leak into another user's retrieval.
    if (attachmentEvidence.evidenceBlock) {
      const sanitizedAttachmentEvidence = sanitizeUntrustedEvidence(
        attachmentEvidence.evidenceBlock,
      );
      state.ragEvidence = [
        state.ragEvidence,
        wrapUntrustedEvidence(sanitizedAttachmentEvidence.text),
      ]
        .filter(Boolean)
        .join("\n\n");
      ragCitations = [...ragCitations, ...attachmentEvidence.citations];

      logSafetyOutcome(req, {
        stage: "attachment_retrieval",
        action: sanitizedAttachmentEvidence.injectionDetected ? "sanitized" : "accepted",
        reason: sanitizedAttachmentEvidence.injectionDetected
          ? "prompt_injection_in_attachment_evidence"
          : "attachment_evidence_loaded",
        redactions: sanitizedAttachmentEvidence.redactions,
        documentCount: attachmentEvidence.readableDocuments.length,
        citationCount: attachmentEvidence.citations.length,
        recalled: usingRecalledDocuments,
      });
    }

    const unreadableAttachmentsNotice = buildUnreadableAttachmentsNotice(
      attachmentEvidence.unreadableDocuments,
    );
    // The model must know these were uploaded earlier, or it will answer that the
    // user never provided a document.
    const recalledAttachmentsNotice = usingRecalledDocuments
      ? `## Documents from earlier in this conversation\n\nThe user uploaded ${evidencePdfs
          .map((attachment) => `"${attachment.name}"`)
          .join(", ")} earlier in this conversation. They are asking about that ` +
        `upload now. Treat phrases like "that report", "the PDF", or "the document" as ` +
        `referring to it, and use the attached document evidence below. Never say the ` +
        `document was not provided.`
      : "";
    // No text, no images, and no question: answering from nothing would invite
    // fabrication, so return the deterministic "unreadable" message instead.
    const allDocumentsUnreadable =
      evidencePdfs.length > 0 &&
      attachmentEvidence.readableDocuments.length === 0 &&
      imageAttachments.length === 0 &&
      !content;

    // Build unified system prompt from state (symptom analysis + escalation + history).
    // NOTE: Generation is buffered until safety and citation validation finish.
    // The remaining enrichment engines (assessment, validation, confidence,
    // self-care, OTC, remedies, recovery, prevention, risk, triage, lab tests,
    // memory, RAG persistence) still run in the background AFTER delivery so
    // time-to-response stays reasonable.
    //
    // For high-risk medical queries, prepend a safety prefix that forces
    // the LLM to use uncertainty language and recommend professional consultation.
    const highRiskPrefix = riskClassification?.riskLevel === "high_risk"
      ? buildHighRiskPrefix()
      : "";
    const evidenceRefs = buildEvidenceRefBlock(ragCitations);

    // Images carry no extracted text, so they cannot be quoted or used as model
    // evidence refs. They are still the source the answer was grounded in, so
    // add them to the citation set after the refs are built: the footer then
    // links back to the uploaded image instead of citing unrelated literature.
    const imageCitations: CitationEvidence[] = imageAttachments.map((attachment) => ({
      chunkId: `${attachment.id}:image`,
      documentId: attachment.id,
      organization: "Uploaded image",
      guidelineName: attachment.name,
      sourceName: attachment.name,
      evidenceText: "",
      confidence: "high",
      relevanceScore: 1,
      sourceType: "attachment",
    }));
    if (imageCitations.length > 0) {
      ragCitations = [...ragCitations, ...imageCitations];
    }

    // The vision model only accepts three images per request. Load the images
    // once, send the first three directly, and summarize any remainder through
    // a separate vision call so up to six attachments still get analyzed.
    const loadedImages = hasImages ? loadImageEntries(userAttachments) : [];
    const primaryImages = loadedImages.slice(0, MAX_VISION_IMAGES_PER_REQUEST);
    const additionalImages = loadedImages.slice(MAX_VISION_IMAGES_PER_REQUEST);
    const additionalImageObservations =
      additionalImages.length > 0
        ? await describeAdditionalImages(additionalImages)
        : null;
    const additionalImagesNotice =
      additionalImages.length > 0 && !additionalImageObservations
        ? `\n\n[Note: ${additionalImages.length} additional attached image(s) could not be analyzed. Only the ${primaryImages.length} directly attached image(s) were examined; tell the user if the answer does not cover all attachments.]`
        : "";

    const systemContent =
      highRiskPrefix +
      buildSystemPrompt(state) +
      (evidenceRefs.block ? `\n\n${evidenceRefs.block}` : "") +
      `\n\n${STRUCTURED_ANSWER_INSTRUCTIONS}` +
      (hasImages ? `\n\n${IMAGE_ANALYSIS_SYSTEM_PROMPT}` : "") +
      (recalledAttachmentsNotice ? `\n\n${recalledAttachmentsNotice}` : "") +
      (attachmentEvidence.evidenceBlock ? `\n\n${ATTACHMENT_EVIDENCE_INSTRUCTIONS}` : "") +
      (unreadableAttachmentsNotice ? `\n\n${unreadableAttachmentsNotice}` : "") +
      additionalImagesNotice;

    // Open the SSE stream, but do not write any model output yet.
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    let generationUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    // Replay prior turns with the documents they carried, so the model keeps
    // continuity instead of concluding that no document was ever shared.
    const historyForModel = history.map((m) => {
      const documents = (m.attachments ?? []).filter(
        (attachment) => attachment.type === "document",
      );
      const attachmentNote =
        documents.length > 0
          ? `\n\n[The user attached ${documents
              .map((document) => `"${document.name}"`)
              .join(", ")} with this message.]`
          : "";
      return {
        role: (m.role === "assistant" ? "assistant" : "user") as "user" | "assistant",
        content: `${m.content}${attachmentNote}`,
      };
    });

    let userContent: string | VisionPart[];
    if (hasImages) {
      const parts: VisionPart[] = [];
      const textForModel = content || (pdfAttachments.length > 0 ? effectiveQuestion : "");
      if (textForModel) parts.push({ type: "text", text: textForModel });
      parts.push(...primaryImages.map((entry) => entry.part));
      if (additionalImageObservations) {
        parts.push({ type: "text", text: additionalImageObservations });
      }
      userContent = parts.length > 0 ? parts : [{ type: "text", text: "[Image message]" }];
    } else {
      userContent = effectiveQuestion;
    }

    const generationController = new AbortController();
    const generationTimeout = setTimeout(() => generationController.abort(), 60_000);

    const config = getModelConfig();

    let candidateWithFooter: string;
    // Model-authored answer without the deterministic citation footer. Safety
    // scanning uses this so quoted source passages cannot trip a content rule.
    let candidateBody: string;

    // Evidence abstention: retrieval ran but the best passage did not clear the
    // relevance floor. Skip grounded generation entirely rather than letting the
    // model turn weak passages into a confident medical answer. Attachments and
    // images are request-scoped evidence and bypass this shared-KB floor.
    const abstainFromGeneration =
      ragOutcome === "insufficient_evidence" &&
      !allDocumentsUnreadable &&
      attachmentEvidence.citations.length === 0 &&
      imageAttachments.length === 0 &&
      evidencePdfs.length === 0;

    if (abstainFromGeneration) {
      logSafetyOutcome(req, {
        stage: "generation",
        action: "abstain",
        reason: "insufficient_evidence",
      });
      candidateWithFooter =
        ragNoEvidenceMessage ||
        "No high-confidence medical evidence was found for this specific question.";
      candidateBody = candidateWithFooter;
      ragCitations = [];
    } else if (allDocumentsUnreadable) {
      // Deterministic safe response: never ask the model to summarise evidence
      // that was not extracted. The static text still passes the safety gate.
      logSafetyOutcome(req, {
        stage: "generation",
        action: "fallback",
        reason: "attachment_unreadable",
      });
      candidateWithFooter = UNREADABLE_ATTACHMENT_MESSAGE;
      candidateBody = UNREADABLE_ATTACHMENT_MESSAGE;
    } else {
      // Structured generation: one validated JSON object, buffered. Groq does not
      // stream structured outputs, and this route only writes text after
      // validation anyway, so the client-visible SSE contract is unchanged.
      const primaryModel = hasImages ? config.visionModel : config.chatModel;
      const userTurn = { role: "user" as const, content: userContent };
      // Document evidence is supplied separately, so a recent window is enough
      // for continuity and keeps the token count within free-tier limits.
      const generationMessages = [
        ...historyForModel.slice(-MAX_HISTORY_MESSAGES_FOR_MODEL),
        userTurn,
      ];

      const requestGeneration = (
        model: string,
        messages: Array<{ role: "user" | "assistant"; content: any }>,
        timeoutMs: number,
        onProviderError?: (detail: StructuredGenerationErrorDetail) => void,
      ) =>
        withTimeout(
          llm.generateStructured({
            systemPrompt: systemContent,
            messages,
            model,
            schemaName: ANSWER_CONTRACT_NAME,
            jsonSchema: ANSWER_JSON_SCHEMA as unknown as Record<string, unknown>,
            mode: hasImages ? "json_object" : "json_schema",
            signal: generationController.signal,
            onProviderError,
          }),
          timeoutMs,
          "structured_generation",
        );

      // Sizes only — never prompt or document text.
      logSafetyOutcome(req, {
        stage: "generation",
        action: "request",
        model: primaryModel,
        systemChars: systemContent.length,
        historyMessages: generationMessages.length,
        evidenceChars: attachmentEvidence.evidenceBlock.length,
        documentCount: evidencePdfs.length,
      });

      let generation: Awaited<ReturnType<typeof llm.generateStructured>> | undefined;
      let providerFailure: StructuredGenerationErrorDetail | undefined;
      try {
        generation = await requestGeneration(
          primaryModel,
          generationMessages,
          60_000,
          (detail) => {
            providerFailure = detail;
          },
        );

        // Free-tier token limits and transient provider outages are the usual
        // failure on document prompts. Retry once on the smaller JSON model,
        // which has a separate quota, with history dropped to shrink the request.
        if (
          generation.error &&
          !hasImages &&
          isProviderCapacityError(providerFailure)
        ) {
          logSafetyOutcome(req, {
            stage: "generation",
            action: "retry",
            reason: "provider_capacity",
            providerStatus: providerFailure?.status,
            providerCode: providerFailure?.code,
            providerMessage: providerFailure?.message,
            model: primaryModel,
            fallbackModel: config.jsonModel,
          });
          providerFailure = undefined;
          generation = await requestGeneration(
            config.jsonModel,
            [userTurn],
            45_000,
            (detail) => {
              providerFailure = detail;
            },
          );
        }
      } catch (err) {
        const providerError = err as {
          name?: string;
          message?: string;
          status?: number;
          code?: string;
        };
        generation = {
          data: null,
          error: /abort|timeout|timed out/i.test(
            err instanceof Error ? err.message : String(err),
          )
            ? "provider_timeout"
            : "provider_error",
        };
        // Safe diagnostic: provider name/status/code and its message, which
        // describes limits or auth problems rather than patient content.
        logSafetyOutcome(req, {
          stage: "generation",
          action: "error",
          reason: generation.error,
          errorName: providerError.name ?? "UnknownError",
          providerStatus: providerError.status,
          providerCode: providerError.code,
          providerMessage: (providerError.message ?? "").slice(0, 300),
          model: primaryModel,
        });
      } finally {
        // If our own timeout won the race, make sure the in-flight provider call
        // is cancelled rather than left running in the background.
        if (generation?.error === "provider_timeout") generationController.abort();
        clearTimeout(generationTimeout);
      }

      // Defensive: a rejected generation is always mapped above, but never let an
      // undefined result fall through to the contract parser.
      if (!generation) {
        generation = { data: null, error: "provider_error" };
      }

      if (generation.usage) generationUsage = generation.usage;

      if (generation.error) {
        logSafetyOutcome(req, {
          stage: "generation",
          action: "error",
          reason: generation.error,
          providerStatus: providerFailure?.status,
          providerCode: providerFailure?.code,
          providerMessage: providerFailure?.message,
          model: primaryModel,
        });

        // Roll back the persisted user message so a retry does not duplicate it.
        try {
          await db.delete(messagesTable).where(eq(messagesTable.id, userMessage.id));
          if (hasAttachments) {
            await db
              .update(chatAttachmentsTable)
              .set({ messageId: null, conversationId: null })
              .where(inArray(chatAttachmentsTable.id, attachmentIds));
          }
        } catch {
          // best-effort rollback
        }
        // Generic message only; the code lets the client explain a temporary
        // capacity problem without exposing provider details.
        const code =
          generation.error === "provider_timeout"
            ? "provider_timeout"
            : isProviderCapacityError(providerFailure)
              ? "provider_busy"
              : "provider_error";
        res.write(`data: ${JSON.stringify({ error: SAFE_GENERATION_ERROR, code })}\n\n`);
        res.end();
        return;
      }

      // Validate the structured payload before rendering anything. Malformed or
      // incomplete output, and citations that do not resolve to retrieved
      // evidence, become the static safe fallback. That fallback is still subject
      // to the safety gate and citation validator below.
      const parsedContract = parseAnswerContract(generation.data);
      if (!parsedContract.ok) {
        logSafetyOutcome(req, {
          stage: "generation",
          action: "fallback",
          reason: `structured_response_${parsedContract.reason}`,
        });
        candidateWithFooter = SAFE_FALLBACK_MESSAGE;
        candidateBody = SAFE_FALLBACK_MESSAGE;
      } else {
        const resolved = resolveAnswerContract(
          parsedContract.value,
          evidenceRefs.references,
          ragCitations,
        );
        if (!resolved.ok) {
          logSafetyOutcome(req, {
            stage: "generation",
            action: "fallback",
            reason: `structured_response_${resolved.reason}`,
          });
          candidateWithFooter = SAFE_FALLBACK_MESSAGE;
          candidateBody = SAFE_FALLBACK_MESSAGE;
        } else {
          logSafetyOutcome(req, {
            stage: "generation",
            action: "accepted",
            reason: `structured_response_${resolved.reason}`,
            citationCount: resolved.citations.length,
          });
          candidateBody = resolved.text;
          candidateWithFooter = resolved.text + buildCitationFooter(resolved.citations);
        }
      }
    }

    // ── Safety & Guardrails Evaluation (bounded) ──
    let safetyEvaluation: Awaited<ReturnType<SafetyFramework["evaluate"]>> | null = null;
    let safetyError: string | undefined;
    try {
      const safetyFramework = new SafetyFramework();
      safetyEvaluation = await withTimeout(
        safetyFramework.evaluate(candidateBody, {
          userId,
          conversationId: id,
          queryText: effectiveQuestion,
          evidenceText: ragCitations.map((c) => c.evidenceText).join("\n"),
          retrievedChunks: ragCitations.map((c) => c.evidenceText),
        }),
        safetyTimeoutMs(),
        "safety_evaluation",
      );
    } catch (safetyErr) {
      safetyError = safetyErr instanceof Error ? safetyErr.message : String(safetyErr);
      logSafetyOutcome(req, {
        stage: "safety",
        action: "error",
        reason: "safety_evaluation_error",
        errorName: safetyErr instanceof Error ? safetyErr.name : "UnknownError",
      });
    }

    // ── Final delivery gate ──
    // Reject on: missing/incomplete safety evaluation, non-allow verdict,
    // unverifiable citation identifiers, definitive diagnosis, or
    // individualized medication/dosage instructions.
    const gate = applyResponseGate({
      generatedText: candidateWithFooter,
      bodyText: candidateBody,
      citations: ragCitations,
      safety: safetyEvaluation,
      safetyError,
    });
    const deliveredText = gate.responseText;
    deliveryGateReason = gate.reason;
    state.finalResponse = deliveredText;

    // Safe diagnostic: an identifier the model wrote that does not trace back
    // to retrieved evidence (never the answer or query text itself). Captured
    // so a production fallback is diagnosable without server log access.
    const citationIssues = gate.citationValidation.issues.slice(0, 5).map((issue) =>
      issue.slice(0, 200),
    );

    logSafetyOutcome(req, {
      stage: "delivery",
      action: gate.safe ? "delivered" : "fallback",
      reason: gate.reason,
      safetyAction: safetyEvaluation?.action ?? "unavailable",
      safetyStatus: safetyEvaluation?.overallStatus ?? "unavailable",
      citationCount: ragCitations.length,
      citationValid: gate.citationValidation.valid,
      citationIssues,
      fallbackUsed: !gate.safe,
      riskLevel: riskClassification?.riskLevel ?? "unknown",
    });

    // ── Persist safety evaluation, including failed/timeout checks ──
    try {
      await db.insert(safetyEvaluationsTable).values({
        userId,
        conversationId: id,
        responseText: deliveredText,
        queryText: content,
        overallStatus: gate.safe ? safetyEvaluation?.overallStatus ?? "passed" : "blocked",
        action: gate.safe ? safetyEvaluation?.action ?? "allow" : "block",
        fallbackMessage: gate.safe ? safetyEvaluation?.fallbackMessage : deliveredText,
        originalResponse: gate.safe
          ? safetyEvaluation?.originalResponse
          : candidateWithFooter,
        passedCount: safetyEvaluation?.results.filter((r) => r.status === "passed").length ?? 0,
        warningCount: safetyEvaluation?.results.filter((r) => r.status === "warning").length ?? 0,
        failedCount: safetyEvaluation?.results.filter((r) => r.status === "failed").length ?? 0,
        qualityScore: safetyEvaluation?.scores.qualityScore ?? null,
        hallucinationScore: safetyEvaluation?.scores.hallucinationScore ?? null,
        confidenceScore: safetyEvaluation?.scores.confidenceScore ?? null,
        clinicalRiskScore: safetyEvaluation?.scores.clinicalRiskScore ?? null,
        latencyMs: safetyEvaluation?.latencyMs ?? null,
      }).execute();
    } catch (safetyErr) {
      logSafetyOutcome(req, {
        stage: "safety_persistence",
        action: "error",
        reason: "safety_persistence_error",
        errorName: safetyErr instanceof Error ? safetyErr.name : "UnknownError",
      });
    }

    // ── Persist AI message (validated text only) ──
    const [aiMessage] = await db
      .insert(messagesTable)
      .values({ conversationId: id, role: "assistant", content: deliveredText })
      .returning();

    // ── Update conversation metadata ──
    // Reuse the persisted user-message text so a document-only message shows
    // "Attached a document" rather than "Sent an image".
    const lastMsgText = content || userMessage.content || "Sent an image";
    const isFirstMessage = conv.lastMessage === null;
    await db
      .update(conversationsTable)
      .set({
        lastMessage: lastMsgText.slice(0, 100),
        updatedAt: new Date(),
        ...(isFirstMessage ? { title: generateTitle(lastMsgText) } : {}),
      })
      .where(eq(conversationsTable.id, id));

    // Deliver the validated text using the existing SSE event contract.
    for (const chunk of splitForSse(deliveredText)) {
      res.write(`data: ${JSON.stringify({ content: chunk })}\n\n`);
    }
    res.write(
      `data: ${JSON.stringify({ done: true, userMessage, aiMessage })}\n\n`,
    );
    res.end();

    // ── Background enrichment pipeline (fire-and-forget) ──
    // The enrichment engines below each make a separate LLM call. Running them
    // sequentially BEFORE streaming caused time-to-first-token to balloon (provider
    // rate limits throttle the chain of calls). They are now executed after the
    // response is delivered; they update memory, reports, summaries and lab tests.
    void (async () => {
      try {
        // ── Pipeline: Step 3 — Route (follow-up or DDx) ──
        if (state.symptomAnalysis && !isEmergency && !hasRedFlags) {
          if (state.symptomAnalysis.assessmentReady) {
            // Step 4 — Differential Diagnosis
            try {
              state.differentialDiagnosis = await generateAssessment(
                state.symptomAnalysis,
                history.map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
                content.trim(),
              );
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              console.error("[conversations] assessment generation failed:", msg);
            }

            // Step 5 — Medical Knowledge Validation
            if (state.differentialDiagnosis) {
              try {
                state.validation = await validateAssessment(state.differentialDiagnosis, state.symptomAnalysis);
                if (state.validation && state.validation.issues.length > 0) {
                  console.log("[conversations] validation issues:", state.validation.issues.length);
                }
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                console.error("[conversations] validation failed:", msg);
              }
            }

            // Step 6 — Confidence & Uncertainty Evaluation
            const ddxForConfidence = getEffectiveDDx(state);
            if (ddxForConfidence) {
              try {
                state.confidence = await assessConfidence(
                  state.symptomAnalysis,
                  ddxForConfidence,
                  state.validation,
                  history.map((m) => ({ role: m.role, content: m.content })),
                );
                if (state.confidence) {
                  console.log(`[conversations] confidence score: ${state.confidence.confidenceScore} (${state.confidence.overallConfidence})`);
                }
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                console.error("[conversations] confidence assessment failed:", msg);
              }
            }
          } else if (state.symptomAnalysis.allSymptoms.length > 0) {
            // Step 3b — Follow-up Question Engine
            try {
              state.followUp = await generateFollowUpQuestions(
                state.symptomAnalysis,
                history.map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
                content.trim(),
              );
              if (state.followUp && state.followUp.questions.length > 0) {
                console.log(`[conversations] follow-up: ${state.followUp.questions.length} questions`);
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              console.error("[conversations] follow-up generation failed:", msg);
            }
          }
        }

        // ── Pipeline: Step 7 — Self-Care Guidance Engine ──
        if (state.symptomAnalysis && state.differentialDiagnosis && !isEmergency && !hasRedFlags) {
          try {
            const ddx = getEffectiveDDx(state);
            state.selfCare = await generateSelfCarePlan(
              state.symptomAnalysis,
              ddx,
              state.confidence?.confidenceScore ?? null,
            );
            if (state.selfCare) {
              console.log(`[conversations] self-care: ${state.selfCare.recommendations.length} recommendations`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] self-care generation failed:", msg);
          }

          // Step 8 — OTC Medication Guidance Engine
          try {
            const ddx = getEffectiveDDx(state);
            state.otcGuidance = await generateOTCGuidance(
              state.symptomAnalysis,
              ddx,
              state.confidence?.confidenceScore ?? null,
            );
            if (state.otcGuidance) {
              console.log(`[conversations] OTC guidance: ${state.otcGuidance.recommendations.length} medications`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] OTC guidance generation failed:", msg);
          }

          // Step 9 — Home Remedies & Traditional Wellness Engine
          try {
            const emergencyLevel = state.escalation?.escalationLevel === "emergency";
            state.remedyPlan = await generateRemedyPlan(
              state.symptomAnalysis,
              getEffectiveDDx(state),
              emergencyLevel,
            );
            if (state.remedyPlan && state.remedyPlan.homeRemedies.length > 0) {
              console.log(`[conversations] Remedy plan: ${state.remedyPlan.homeRemedies.length} remedies, ${state.remedyPlan.traditionalWellness.length} traditional`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] Remedy plan generation failed:", msg);
          }

          // Step 10 — Recovery Timeline & Monitoring Engine
          try {
            state.recoveryPlan = await generateRecoveryPlan(
              state.symptomAnalysis,
              getEffectiveDDx(state),
              state.confidence,
              state.escalation,
            );
            if (state.recoveryPlan && state.recoveryPlan.recoveryTimelines.length > 0) {
              console.log(`[conversations] Recovery plan: ${state.recoveryPlan.recoveryTimelines.length} timelines, status: ${state.recoveryPlan.recoveryStatus}`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] Recovery plan generation failed:", msg);
          }

          // Step 11 — Prevention & Lifestyle Engine
          try {
            const emergencyLevel = state.escalation?.escalationLevel === "emergency";
            state.preventionPlan = await generatePreventionPlan(
              state.symptomAnalysis,
              getEffectiveDDx(state),
              state.symptomAnalysis.clinicalProfile ?? null,
              emergencyLevel,
            );
            if (state.preventionPlan && state.preventionPlan.wellnessTips.length > 0) {
              console.log(`[conversations] Prevention: ${state.preventionPlan.wellnessTips.length} tips, ${state.preventionPlan.healthEducation.length} education items`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] Prevention plan generation failed:", msg);
          }
        }

        // ── Pipeline: Step 12 — Health Risk Scoring Engine ──
        if (state.symptomAnalysis) {
          try {
            state.healthRiskScore = await calculateHealthRiskScore(
              state.symptomAnalysis,
              getEffectiveDDx(state),
              state.confidence,
              state.escalation,
            );
            if (state.healthRiskScore) {
              console.log(`[conversations] Health risk score: ${state.healthRiskScore.overallScore} (${state.healthRiskScore.riskCategory})`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] Health risk score generation failed:", msg);
          }
        }

        // ── Pipeline: Step 13 — Care Recommendation & Triage Engine ──
        if (state.symptomAnalysis) {
          try {
            state.careRecommendation = await generateCareRecommendation(
              state.symptomAnalysis,
              getEffectiveDDx(state),
              state.confidence,
              state.escalation,
              state.healthRiskScore,
            );
            if (state.careRecommendation) {
              console.log(`[conversations] Care recommendation: ${state.careRecommendation.careRecommendation} (escalation: ${state.careRecommendation.escalationRequired})`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] Care recommendation generation failed:", msg);
          }
        }

        // ── Pipeline: Step 14 — Laboratory Test Recommendation Engine ──
        if (state.symptomAnalysis && !isEmergency && state.differentialDiagnosis) {
          try {
            state.laboratoryTests = await recommendLabTests(
              state.symptomAnalysis,
              getEffectiveDDx(state),
              state.confidence,
              state.escalation,
              state.healthRiskScore,
            );
            if (state.laboratoryTests) {
              const n = state.laboratoryTests.recommendedTests.length;
              console.log(`[conversations] lab tests: ${n > 0 ? `${n} recommended` : "no tests needed"}`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] lab test recommendation failed:", msg);
          }
        }

        // ── Pipeline: Step 15a — Retrieve & inject relevant medical memories ──
        try {
          const currentSymptoms = state.symptomAnalysis?.allSymptoms.map(s => s.normalized) ?? [];
          const currentDiagnoses = getEffectiveDDx(state)?.conditions.map(c => c.name) ?? [];
          const relevant = await getRelevantMemories(userId, currentSymptoms, currentDiagnoses);
          if (relevant.length > 0) {
            state.relevantMemories = formatMemoriesForPrompt(relevant);
            state.userId = userId;
            console.log(`[conversations] injected ${relevant.length} relevant memories`);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[conversations] memory retrieval failed:", msg);
        }

        // ── Pipeline: Step 15b — Persist RAG citations for observability ──
        // Attachment citations reference chat_attachment ids, not
        // medical_documents/document_chunks rows, so they are excluded from the
        // knowledge-base citation table (which enforces those foreign keys).
        const persistableCitations = ragCitations.filter(
          (citation) => citation.sourceType !== "attachment",
        );
        if (persistableCitations.length > 0) {
          try {
            const citationEngine = new (await import("../lib/rag/retrieval/citationEngine")).CitationEngine();
            await citationEngine.persistCitations(persistableCitations, {
              userId,
              conversationId: id,
              pipelineStage: "diagnosis",
            });
            console.log(`[conversations] persisted ${persistableCitations.length} RAG citations`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] citation persistence failed:", msg);
          }
        }

        // ── Post-stream: Save Lab Test Recommendations ──
        if (state.laboratoryTests) {
          try {
            await db
              .update(conversationsTable)
              .set({ laboratoryTests: state.laboratoryTests } as any)
              .where(eq(conversationsTable.id, id));
            console.log("[conversations] lab tests saved");
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] lab tests save failed:", msg);
          }
        }

        // ── Personalized Clinical Summary ──
        if (state.symptomAnalysis && aiMessage) {
          try {
            const ddx = getEffectiveDDx(state);
            state.clinicalSummary = await generateClinicalSummary(
              state.symptomAnalysis,
              ddx,
              state.validation,
              state.confidence,
              history.map((m) => ({ role: m.role, content: m.content })),
              content.trim(),
            );
            if (state.clinicalSummary) {
              await db
                .update(conversationsTable)
                .set({ clinicalSummary: state.clinicalSummary } as any)
                .where(eq(conversationsTable.id, id));
              console.log("[conversations] clinical summary saved");
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] summary generation failed:", msg);
          }
        }

        // ── Save medical memory ──
        if (state.symptomAnalysis) {
          try {
            const memory = extractMedicalMemory(state, userId, id);
            await saveMedicalMemory(userId, id, memory);
            console.log("[conversations] medical memory saved");
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] memory save failed:", msg);
          }
        }

        // ── Auto-generate Medical Report ──
        if (state.symptomAnalysis) {
          try {
            const report = generateReport(state, conv.createdAt.toISOString());
            report.reportId = id;
            const reportSummary = generateReportSummary(report);
            await db
              .insert(healthReportsTable)
              .values({
                userId,
                conversationId: id,
                title: `Consultation Report - ${new Date().toLocaleDateString()}`,
                summary: reportSummary,
                score: report.riskAssessment.overallScore || null,
                highlights: report.differentialDiagnoses.slice(0, 3).map(d => `${d.condition} (${d.confidence}%)`),
                reportData: report as any,
              })
              .onConflictDoNothing();
            console.log("[conversations] medical report auto-generated");
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[conversations] report generation failed:", msg);
          }
        }

        // ── Observability: Record consultation analytics ──
        try {
          const obsAnalytics = new AnalyticsCollector();
          await obsAnalytics.recordTelemetry({
            conversationId: id,
            userId,
            durationMs: Date.now() - conv.createdAt.getTime(),
            followUpCount: state.symptomAnalysis?.followUpQuestions?.length ?? 0,
            tokensInput: generationUsage.promptTokens,
            tokensOutput: generationUsage.completionTokens,
            llmProvider: llm.primary?.name ?? "groq",
            llmModel: hasImages ? config.visionModel : config.chatModel,
            responseLatencyMs: 0,
            safetyInterventions: 0,
            validationOutcome: (() => {
              const findings = citationIssues.slice();
              for (const result of safetyEvaluation?.results ?? []) {
                if (result.status === "passed") continue;
                findings.push(
                  `${result.validatorName}:${result.status}:${result.suggestedAction}:${(result.message ?? "").slice(0, 140)}`,
                );
              }
              const detail = findings.join(" | ").slice(0, 700);
              return detail ? `${deliveryGateReason} [${detail}]` : deliveryGateReason;
            })(),
            retrievalConfig: {
              chunksRetrieved: ragCitations.length,
              fusion: "weighted",
            },
            confidenceScore: state.confidence?.confidenceScore ?? undefined,
            finalRiskCategory: state.healthRiskScore?.riskCategory ?? undefined,
            recommendationCategory: state.careRecommendation?.careRecommendation ?? undefined,
            hadEscalation: state.escalation?.isEmergency ?? false,
            hadFallback: false,
          });

          const providerComparator = new ProviderComparator();
          await providerComparator.recordCall({
            provider: llm.primary?.name ?? "groq",
            model: hasImages ? config.visionModel : config.chatModel,
            taskType: "generation",
            latencyMs: 0,
            tokensInput: generationUsage.promptTokens,
            tokensOutput: generationUsage.completionTokens,
            success: true,
          });
        } catch (obsErr) {
          console.error("[observability] recording failed:", obsErr);
        }
      } catch (err) {
        (req as any).log.error(
          { errorName: err instanceof Error ? err.name : "UnknownError" },
          "background enrichment failed",
        );
      }
    })();
  } catch (err) {
    (req as any).log.error(
      { errorName: err instanceof Error ? err.name : "UnknownError" },
      "send message failed",
    );
    if (!res.headersSent) {
      res.status(500).json({ error: "Failed to send message" });
    } else {
      res.write(`data: ${JSON.stringify({ error: SAFE_GENERATION_ERROR, code: "server_error" })}\n\n`);
      res.end();
    }
  }
});

export default router;
