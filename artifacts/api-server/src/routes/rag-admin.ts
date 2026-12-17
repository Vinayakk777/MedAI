import { Router, type IRouter } from "express";
import { requireAdmin } from "../middlewares/requireAdmin";
import { db, knowledgeSourcesTable, medicalDocumentsTable, documentChunksTable, retrievalLogsTable, citationRecordsTable, EMBEDDING_DIMENSIONS } from "@workspace/db";
import { eq, desc, and, sql, count } from "drizzle-orm";
import { createEmbedder, createOptionalEmbedder } from "../lib/rag/embeddings/embedder";
import { IngestionPipeline } from "../lib/rag/ingestion/pipeline";
import { HybridSearchEngine } from "../lib/rag/retrieval/hybridSearch";
import { PgVectorStore } from "../lib/rag/vector-store/pgVectorStore";
import { getRagEngine, resetRagEngine } from "../lib/rag/ragEngine";
import { getAllProviders } from "../lib/rag/providers/knowledgeSourceProvider";
import { ragCache } from "../lib/rag/cache";
import { getAllChunkers } from "../lib/rag/ingestion/chunkingStrategy";

const router: IRouter = Router();

// ─── Health check ───

router.get("/rag-admin/health", requireAdmin, async (_req, res) => {
  try {
    const engine = getRagEngine();
    await engine.ensureSetup();
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ status: "error", error: "Internal server error" });
  }
});

// ─── Embedding provider diagnostic ───
// Admin-only. Returns the provider/model, the returned vector width, and the
// provider's error text so a broken key, quota, or retired model can be
// identified without reading server logs.

router.get("/rag-admin/embedding-check", requireAdmin, async (_req, res) => {
  const configured = process.env.OPENAI_API_KEY
    ? "openai"
    : process.env.GOOGLE_AI_API_KEY
      ? "google"
      : "none";
  try {
    const embedder = createEmbedder();
    const started = Date.now();
    const vector = await embedder.generateEmbedding(
      "MedAI embedding health check: normal resting heart rate is 60 to 100 bpm.",
    );
    res.json({
      ok: vector.length > 0,
      configured,
      provider: embedder.model,
      declaredDimensions: embedder.dimensions,
      returnedDimensions: vector.length,
      latencyMs: Date.now() - started,
    });
  } catch (err) {
    res.json({
      ok: false,
      configured,
      error: (err instanceof Error ? err.message : String(err))
        .replace(/\s+/g, " ")
        .slice(0, 500),
    });
  }
});

// ─── Knowledge-base schema diagnostic ───
// Admin-only. Ingestion can fail because a production table predates a column
// that the Drizzle schema now inserts, so expose the live column list.

router.get("/rag-admin/schema", requireAdmin, async (_req, res) => {
  try {
    const result = await db.execute(sql`
      SELECT
        c.table_name,
        c.column_name,
        c.data_type,
        c.udt_name,
        c.is_nullable,
        c.column_default,
        format_type(a.atttypid, a.atttypmod) AS formatted_type
      FROM information_schema.columns c
      JOIN pg_class cls
        ON cls.relname = c.table_name
       AND cls.relnamespace = 'public'::regnamespace
      JOIN pg_attribute a
        ON a.attrelid = cls.oid
       AND a.attname = c.column_name
       AND a.attnum > 0
       AND NOT a.attisdropped
      WHERE c.table_schema = 'public'
        AND c.table_name IN ('document_chunks', 'medical_documents')
      ORDER BY c.table_name, c.ordinal_position
    `);
    const rows = ((result as { rows?: unknown[] }).rows ?? result ?? []) as Array<{
      table_name: string;
      column_name: string;
      data_type: string;
      udt_name: string;
      is_nullable: string;
      column_default: string | null;
      formatted_type: string;
    }>;
    res.json({
      columns: rows,
      documentChunks: rows
        .filter((row) => row.table_name === "document_chunks")
        .map((row) => `${row.column_name}:${row.formatted_type}`),
      medicalDocuments: rows
        .filter((row) => row.table_name === "medical_documents")
        .map((row) => `${row.column_name}:${row.formatted_type}`),
    });
  } catch (err) {
    res.status(500).json({
      error: "Schema inspection failed",
      detail: (err instanceof Error ? err.message : String(err)).slice(0, 300),
    });
  }
});

// ─── Chunk insert probe ───
// Admin-only. Reproduces the exact chunk insert with a zero vector and returns
// the structured Postgres error (code/message/detail/hint). Ingestion reports a
// generic `chunk_persist_failed`, and Drizzle wraps the driver error so the
// actionable reason is otherwise buried under the multi-kilobyte SQL + params.

function pgError(err: unknown): Record<string, unknown> {
  const seen = new Set<unknown>();
  const out: Record<string, unknown> = {};
  let current: unknown = err;
  let depth = 0;
  while (current && typeof current === "object" && depth < 5 && !seen.has(current)) {
    seen.add(current);
    const pg = current as {
      name?: string;
      message?: string;
      code?: string;
      detail?: string;
      hint?: string;
      column?: string;
      table?: string;
      constraint?: string;
      cause?: unknown;
    };
    if (depth === 0 && pg.name) out.name = pg.name;
    if (pg.code) out.code = pg.code;
    if (pg.detail) out.detail = pg.detail;
    if (pg.hint) out.hint = pg.hint;
    if (pg.column) out.column = pg.column;
    if (pg.table) out.table = pg.table;
    if (pg.constraint) out.constraint = pg.constraint;
    if (pg.message && !out.message) {
      out.message = pg.message
        .replace(/\s+/g, " ")
        .slice(0, 400);
    }
    current = pg.cause;
    depth += 1;
  }
  return out;
}

router.get("/rag-admin/ingest-probe", requireAdmin, async (_req, res) => {
  const checks: Record<string, unknown> = {};
  let documentId: string | null = null;
  try {
    const [doc] = await db
      .insert(medicalDocumentsTable)
      .values({
        title: `ingest-probe-${Date.now()}`,
        organization: "MedAI diagnostics",
        rawContent: "probe",
        category: "general",
        documentType: "note",
        isIndexed: false,
      })
      .returning();
    documentId = doc.id;
    checks.documentInsert = "ok";

    try {
      await db.insert(documentChunksTable).values({
        documentId: doc.id,
        sourceId: null,
        index: 0,
        content: "probe",
        contentPreview: "probe",
        section: null,
        heading: null,
        wordCount: 1,
        embedding: new Array(EMBEDDING_DIMENSIONS).fill(0),
        metadata: { probe: true },
        tags: [],
      });
      checks.chunkInsert = "ok";
    } catch (err) {
      checks.chunkInsert = "failed";
      checks.chunkError = pgError(err);
    }
  } catch (err) {
    checks.documentInsert = "failed";
    checks.documentError = pgError(err);
  } finally {
    if (documentId) {
      try {
        await db
          .delete(documentChunksTable)
          .where(eq(documentChunksTable.documentId, documentId));
        await db
          .delete(medicalDocumentsTable)
          .where(eq(medicalDocumentsTable.id, documentId));
      } catch {
        // best-effort cleanup
      }
    }
  }
  res.json(checks);
});

// ─── Retrieval branch probe ───
// Admin-only. Runs the semantic (pgvector) and keyword (full-text) branches
// separately so a provider/schema failure is not reported as "no evidence".

router.get("/rag-admin/retrieval-probe", requireAdmin, async (req, res) => {
  const query = String(req.query.q ?? "").trim();
  if (!query) {
    res.status(400).json({ error: "Query parameter 'q' is required" });
    return;
  }
  try {
    const store = new PgVectorStore();
    const engine = new HybridSearchEngine(store, createOptionalEmbedder());
    const result = await engine.diagnose({ query, topK: 5 });
    res.json({ query, ...result, vectorError: store.lastError });
  } catch (err) {
    res.status(500).json({
      error: "Retrieval probe failed",
      detail: (err instanceof Error ? err.message : String(err)).slice(0, 400),
    });
  }
});

// ─── Vector branch probe ───
// Admin-only. Reports whether embeddings are stored and whether the cosine
// (`<=>`) query itself succeeds, so a silent pgvector failure is visible.

router.get("/rag-admin/vector-probe", requireAdmin, async (req, res) => {
  const query = String(req.query.q ?? "normal resting heart rate").trim();
  const out: Record<string, unknown> = { query };
  try {
    const stats = await db.execute(sql`
      SELECT
        count(*)::int AS chunks,
        count(embedding)::int AS with_embedding,
        min(vector_dims(embedding)) AS min_dims,
        max(vector_dims(embedding)) AS max_dims
      FROM document_chunks
    `);
    out.stats = (stats as { rows?: unknown[] }).rows?.[0] ?? null;
  } catch (err) {
    out.statsError = (err instanceof Error ? err.message : String(err)).slice(0, 400);
  }

  try {
    const embedder = createEmbedder();
    const embedding = await embedder.generateEmbedding(query);
    out.embeddingDims = embedding.length;
    const vec = `[${embedding.join(",")}]`;
    const rows = await db.execute(sql`
      SELECT dc.id, 1 - (dc.embedding <=> ${vec}::vector) AS score
      FROM document_chunks dc
      WHERE dc.embedding IS NOT NULL
      ORDER BY dc.embedding <=> ${vec}::vector ASC
      LIMIT 5
    `);
    out.top = ((rows as { rows?: unknown[] }).rows ?? []).map((row) => {
      const r = row as { id: string; score: number | string };
      return { id: r.id, score: Number(r.score) };
    });
  } catch (err) {
    out.searchError = (err instanceof Error ? err.message : String(err)).slice(0, 400);
  }

  res.json(out);
});

// ─── Stats ───

router.get("/rag-admin/stats", requireAdmin, async (_req, res) => {
  try {
    const pipeline = new IngestionPipeline(createEmbedder());
    const docStats = await pipeline.getDocumentStats();

    const [retrievalCount] = await db
      .select({ value: count() })
      .from(retrievalLogsTable);

    const [citationCount] = await db
      .select({ value: count() })
      .from(citationRecordsTable);

    const [uniqueStages] = await db
      .select({ stages: sql`array_agg(DISTINCT pipeline_stage)` })
      .from(retrievalLogsTable);

    const cacheStats = ragCache.stats();

    res.json({
      documents: docStats,
      retrievalLogs: Number(retrievalCount?.value ?? 0),
      citations: Number(citationCount?.value ?? 0),
      stages: (uniqueStages as any)?.stages ?? [],
      cache: cacheStats,
    });
  } catch (err) {
    (_req as any).log?.error?.({ err }, "Failed to fetch RAG admin stats");
    res.status(500).json({ error: "Failed to fetch stats" });
  }
});

// ─── Knowledge Sources ───

router.get("/rag-admin/sources", requireAdmin, async (_req, res) => {
  try {
    const sources = await db
      .select()
      .from(knowledgeSourcesTable)
      .orderBy(desc(knowledgeSourcesTable.createdAt));
    res.json(sources);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch sources" });
  }
});

router.post("/rag-admin/sources", requireAdmin, async (req, res) => {
  const { slug, name, organization, description, website, sourceType } = req.body;
  if (!slug || !name || !organization) {
    res.status(400).json({ error: "slug, name, and organization are required" });
    return;
  }
  try {
    const [source] = await db
      .insert(knowledgeSourcesTable)
      .values({ slug, name, organization, description, website, sourceType })
      .returning();
    res.json(source);
  } catch (err) {
    res.status(500).json({ error: "Failed to create source" });
  }
});

router.patch("/rag-admin/sources/:id", requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  const updates: Record<string, unknown> = {};
  for (const key of ["slug", "name", "organization", "description", "website", "isActive", "sourceType"]) {
    if (req.body[key] !== undefined) updates[key] = req.body[key];
  }
  try {
    const [source] = await db
      .update(knowledgeSourcesTable)
      .set(updates)
      .where(eq(knowledgeSourcesTable.id, id))
      .returning();
    res.json(source);
  } catch (err) {
    res.status(500).json({ error: "Failed to update source" });
  }
});

// ─── Documents ───

router.get("/rag-admin/documents", requireAdmin, async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Number(req.query.offset) || 0;

  try {
    const docs = await db
      .select()
      .from(medicalDocumentsTable)
      .where(eq(medicalDocumentsTable.isArchived, false))
      .orderBy(desc(medicalDocumentsTable.createdAt))
      .limit(limit)
      .offset(offset);

    const [countResult] = await db
      .select({ value: count() })
      .from(medicalDocumentsTable)
      .where(eq(medicalDocumentsTable.isArchived, false));

    res.json({ documents: docs, total: Number(countResult?.value ?? 0) });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch documents" });
  }
});

// ─── Update document governance status ───

router.patch("/rag-admin/documents/:id/source-status", requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  const sourceStatus = String(req.body?.sourceStatus ?? "").trim().toLowerCase();
  if (!["synthetic", "cleared", "pending"].includes(sourceStatus)) {
    res.status(400).json({
      error: "sourceStatus must be 'synthetic', 'cleared', or 'pending'",
    });
    return;
  }

  try {
    const [document] = await db
      .update(medicalDocumentsTable)
      .set({ sourceStatus })
      .where(eq(medicalDocumentsTable.id, id))
      .returning();
    if (!document) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    ragCache.invalidate();
    res.json(document);
  } catch (err) {
    res.status(500).json({ error: "Failed to update source status" });
  }
});

// ─── Ingest a document ───

router.post("/rag-admin/ingest", requireAdmin, async (req, res) => {
  const { title, organization, sourceId, content, category, documentType, publicationDate, version, tags, chunkerName, maxChunkSize, chunkOverlap, author, url, metadata, sourceStatus } = req.body;

  if (!title || !organization || !content) {
    res.status(400).json({ error: "title, organization, and content are required" });
    return;
  }

  // New admin ingestion starts as `pending` unless the caller explicitly
  // states that the source is synthetic or has been cleared. This keeps an
  // unreviewed upload from becoming retrieval evidence by default.
  const requestedSourceStatus =
    typeof sourceStatus === "string" && sourceStatus.trim()
      ? sourceStatus
      : "pending";

  try {
    const embedder = createEmbedder();
    const pipeline = new IngestionPipeline(embedder);
    const result = await pipeline.ingestDocument({
      title,
      organization,
      sourceId,
      content,
      category,
      documentType: documentType ?? "text",
      publicationDate: publicationDate ? new Date(publicationDate) : undefined,
      version,
      tags,
      author,
      url,
      metadata,
      chunkerName,
      chunkOptions: { maxChunkSize, chunkOverlap },
      sourceStatus: requestedSourceStatus,
    });

    // Clear relevant cache entries
    ragCache.invalidate();

    if (!result.success && result.error === "source_status_not_cleared") {
      res.status(400).json({
        ...result,
        error: "source_status_not_cleared",
        detail:
          "Pass sourceStatus 'synthetic' (fixture) or 'cleared' (reviewed source) to ingest.",
      });
      return;
    }

    res.json(result);
  } catch (err) {
    (req as any).log?.error?.({ err }, "Document ingestion failed");
    // Admin-only route: return the provider/database message so a bad key or
    // missing schema is diagnosable without server log access.
    res.status(500).json({
      error: "Ingestion failed",
      detail: (err instanceof Error ? err.message : String(err))
        .replace(/\s+/g, " ")
        .slice(0, 300),
    });
  }
});

// ─── Re-index ───

router.post("/rag-admin/reindex/:documentId", requireAdmin, async (req, res) => {
  const documentId = String(req.params.documentId);
  try {
    const embedder = createEmbedder();
    const pipeline = new IngestionPipeline(embedder);
    const result = await pipeline.reIndexDocument(documentId);
    if (!result) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    ragCache.invalidate();
    res.json(result);
  } catch (err) {
    (req as any).log?.error?.({ err }, "Re-index failed");
    res.status(500).json({ error: "Re-index failed" });
  }
});

router.post("/rag-admin/reindex-all", requireAdmin, async (req, res) => {
  try {
    const embedder = createEmbedder();
    const pipeline = new IngestionPipeline(embedder);
    const results = await pipeline.reIndexAll();
    ragCache.invalidate();
    res.json({ reindexed: results.length, results });
  } catch (err) {
    (req as any).log?.error?.({ err }, "Re-index all failed");
    res.status(500).json({ error: "Re-index all failed" });
  }
});

// ─── Delete document ───

router.delete("/rag-admin/documents/:id", requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  try {
    const embedder = createEmbedder();
    const pipeline = new IngestionPipeline(embedder);
    await pipeline.deleteDocument(id);
    ragCache.invalidate();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete document" });
  }
});

// ─── Provider info ───

router.get("/rag-admin/providers", requireAdmin, async (_req, res) => {
  const providers = getAllProviders();
  res.json(providers.map((p) => ({
    slug: p.slug,
    name: p.name,
    organization: p.organization,
    description: p.description,
  })));
});

// ─── Chunkers info ───

router.get("/rag-admin/chunkers", requireAdmin, async (_req, res) => {
  const chunkers = getAllChunkers();
  res.json(chunkers.map((c) => ({ name: c.name })));
});

// ─── Clear cache ───

router.post("/rag-admin/clear-cache", requireAdmin, async (_req, res) => {
  ragCache.invalidate();
  res.json({ success: true });
});

// ─── Refresh embeddings for all chunks ───

router.post("/rag-admin/refresh-embeddings", requireAdmin, async (req, res) => {
  try {
    const embedder = createEmbedder();
    const pipeline = new IngestionPipeline(embedder);
    const results = await pipeline.reIndexAll();
    ragCache.invalidate();
    res.json({ refreshed: results.length, results });
  } catch (err) {
    (req as any).log?.error?.({ err }, "Embedding refresh failed");
    res.status(500).json({ error: "Embedding refresh failed" });
  }
});

// ─── Retrieval quality stats ───

router.get("/rag-admin/quality", requireAdmin, async (_req, res) => {
  try {
    const [totalRetrievals] = await db
      .select({ value: count() })
      .from(retrievalLogsTable);

    const [contextUsed] = await db
      .select({ value: count() })
      .from(retrievalLogsTable)
      .where(eq(retrievalLogsTable.contextUsed, true));

    const [fallbacks] = await db
      .select({ value: count() })
      .from(retrievalLogsTable)
      .where(eq(retrievalLogsTable.wasFallback, true));

    const [avgLatency] = await db
      .select({ avg: sql`AVG(latency_ms)` })
      .from(retrievalLogsTable);

    const [last24h] = await db
      .select({ value: count() })
      .from(retrievalLogsTable)
      .where(sql`created_at > NOW() - INTERVAL '24 hours'`);

    const total = Number(totalRetrievals?.value ?? 0);

    res.json({
      totalRetrievals: total,
      contextUsedRate: total > 0 ? Number(contextUsed?.value ?? 0) / total : 0,
      fallbackRate: total > 0 ? Number(fallbacks?.value ?? 0) / total : 0,
      avgLatencyMs: Math.round(Number(avgLatency?.avg ?? 0)),
      retrievalsLast24h: Number(last24h?.value ?? 0),
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch quality stats" });
  }
});

export default router;
