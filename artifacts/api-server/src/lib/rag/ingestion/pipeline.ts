import { db } from "@workspace/db";
import {
  medicalDocumentsTable,
  documentChunksTable,
  knowledgeSourcesTable,
  EMBEDDING_DIMENSIONS,
} from "@workspace/db";
import { eq, and, count, sql } from "drizzle-orm";
import {
  EmbeddingProvider,
  IngestionResult,
  type SourceStatus,
} from "../types";
import { getChunker, getAllChunkers } from "./chunkingStrategy";
import { locateChunkOffsets } from "./offsets";
import { getActiveProviders, fetchFromProvider } from "../providers/knowledgeSourceProvider";

/**
 * Ingestion governance.
 *
 * Only documents that are explicitly synthetic fixtures or have been cleared
 * for use may enter the shared knowledge base. `pending` (and any unknown
 * value) is rejected so a half-reviewed source cannot silently become
 * retrieval evidence. Omitting the field keeps internal/test callers working
 * and is recorded as `synthetic`.
 */
const ALLOWED_SOURCE_STATUSES: readonly SourceStatus[] = ["synthetic", "cleared"];

export function normalizeSourceStatus(value: unknown): SourceStatus | undefined {
  if (value === undefined || value === null || value === "") return "synthetic";
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "synthetic" || normalized === "cleared" || normalized === "pending") {
    return normalized;
  }
  return undefined;
}

/**
 * Truncated, single-line error text safe to return to an admin caller.
 *
 * Drizzle wraps driver failures in a `DrizzleQueryError` whose message is the
 * SQL that failed; the actual Postgres reason (for example "column ... does not
 * exist") lives on `cause`. Include both so a schema problem is diagnosable.
 */
function errorMessage(err: unknown): string {
  const parts: string[] = [];
  const push = (value: unknown) => {
    if (!value) return;
    const text = value instanceof Error ? value.message : String(value);
    if (text && !parts.includes(text)) parts.push(text);
  };

  // The driver cause carries the actionable reason ("expected 768 dimensions,
  // not 1536", "column ... does not exist"). Put it first so the fixed-length
  // detail is not consumed by the (very long) failed SQL.
  const cause = (err as { cause?: unknown } | null)?.cause;
  push(cause);
  if (cause && typeof cause === "object") {
    const pg = cause as { code?: string; detail?: string; hint?: string };
    if (pg.code) parts.push(`code=${pg.code}`);
    if (pg.detail) parts.push(`detail=${pg.detail}`);
    if (pg.hint) parts.push(`hint=${pg.hint}`);
  }
  push(err);

  return parts.join(" | ").replace(/\s+/g, " ").slice(0, 600);
}

export interface IngestionPipelineOptions {
  chunkerName?: string;
  maxChunkSize?: number;
  chunkOverlap?: number;
  batchSize?: number;
}

export class IngestionPipeline {
  private embedder: EmbeddingProvider;

  constructor(embedder: EmbeddingProvider) {
    this.embedder = embedder;
  }

  async ingestDocument(params: {
    sourceId?: string;
    title: string;
    organization: string;
    content: string;
    category?: string;
    documentType?: string;
    publicationDate?: Date;
    version?: string;
    tags?: string[];
    url?: string;
    author?: string;
    metadata?: Record<string, unknown>;
    chunkerName?: string;
    chunkOptions?: { maxChunkSize?: number; chunkOverlap?: number };
    /** Governance gate: synthetic and cleared are accepted, pending is not. */
    sourceStatus?: SourceStatus | string;
    /**
     * Re-indexing deletes the old chunks and then re-ingests the same document.
     * Duplicate detection would otherwise match the document's own checksum and
     * return success without writing a single chunk.
     */
    skipDuplicateCheck?: boolean;
    /** Update this document row in place instead of inserting a new one. */
    reuseDocumentId?: string;
  }): Promise<IngestionResult> {
    const sourceStatus = normalizeSourceStatus(params.sourceStatus);
    if (!sourceStatus || !ALLOWED_SOURCE_STATUSES.includes(sourceStatus)) {
      return {
        documentId: "",
        title: params.title,
        chunkCount: 0,
        success: false,
        sourceStatus,
        error: "source_status_not_cleared",
      };
    }

    const chunker = getChunker(params.chunkerName ?? "recursive_character");
    if (!chunker) {
      return {
        documentId: "",
        title: params.title,
        chunkCount: 0,
        success: false,
        sourceStatus,
        error: "Unknown chunker",
      };
    }

    // The pgvector column is fixed at EMBEDDING_DIMENSIONS. Refuse to write a
    // document whose provider cannot satisfy that contract instead of creating
    // an unindexable record or failing halfway through the insert.
    if (this.embedder.dimensions !== EMBEDDING_DIMENSIONS) {
      return {
        documentId: "",
        title: params.title,
        chunkCount: 0,
        success: false,
        error: "embedding_dimension_mismatch",
      };
    }

    // Duplicate detection: check if a document with the same title and organization already exists
    const pmcid = params.metadata?.pmcid as string | undefined;
    const existingChecksum = pmcid ? `pmcid:${pmcid}` : undefined;
    if (existingChecksum && !params.skipDuplicateCheck && !params.reuseDocumentId) {
      const [existing] = await db
        .select({ id: medicalDocumentsTable.id, chunkCount: medicalDocumentsTable.chunkCount })
        .from(medicalDocumentsTable)
        .where(eq(medicalDocumentsTable.checksum, existingChecksum))
        .limit(1);
      if (existing) {
        return {
          documentId: existing.id,
          title: params.title,
          chunkCount: existing.chunkCount ?? 0,
          success: true,
        };
      }
    }

    // Create or update the document record. Re-indexing reuses the existing
    // row: creating a second document with the same checksum would leave the
    // original unindexed and make the replacement invisible to its viewers.
    const documentValues = {
      sourceId: params.sourceId ?? null,
      title: params.title,
      organization: params.organization,
      rawContent: params.content,
      category: params.category ?? "general",
      documentType: params.documentType ?? "text",
      publicationDate: params.publicationDate ?? null,
      version: params.version ?? null,
      tags: params.tags ?? [],
      url: params.url ?? null,
      author: params.author ?? null,
      metadata: params.metadata ?? {},
      sourceStatus,
      checksum: pmcid ? `pmcid:${pmcid}` : null,
      isIndexed: false,
    };

    const [doc] = params.reuseDocumentId
      ? await db
          .update(medicalDocumentsTable)
          .set(documentValues)
          .where(eq(medicalDocumentsTable.id, params.reuseDocumentId))
          .returning()
      : await db
          .insert(medicalDocumentsTable)
          .values(documentValues)
          .returning();

    // Chunk. A chunker failure is reported, not thrown: callers such as live
    // PubMed ingestion must continue with the next article, and the partially
    // created document must not be left behind as an unindexable orphan.
    const removeOrphan = async () => {
      try {
        await db
          .delete(documentChunksTable)
          .where(eq(documentChunksTable.documentId, doc.id));
        if (params.reuseDocumentId) {
          // Keep the document itself; only drop the failed re-index attempt.
          await db
            .update(medicalDocumentsTable)
            .set({ isIndexed: false, chunkCount: 0 })
            .where(eq(medicalDocumentsTable.id, doc.id));
        } else {
          await db
            .delete(medicalDocumentsTable)
            .where(eq(medicalDocumentsTable.id, doc.id));
        }
      } catch {
        // best-effort cleanup
      }
    };

    let chunks: Awaited<ReturnType<typeof chunker.chunk>>;
    try {
      chunks = await chunker.chunk(params.content, {
        maxChunkSize: params.chunkOptions?.maxChunkSize ?? 1000,
        chunkOverlap: params.chunkOptions?.chunkOverlap ?? 100,
      });
    } catch (err) {
      await removeOrphan();
      return {
        documentId: "",
        title: params.title,
        chunkCount: 0,
        success: false,
        error: "chunking_failed",
        errorDetail: errorMessage(err),
      };
    }

    if (chunks.length === 0) {
      await removeOrphan();
      return {
        documentId: "",
        title: params.title,
        chunkCount: 0,
        success: false,
        sourceStatus,
        error: "no_chunks",
      };
    }

    // Record exact character offsets before trimming/merging information is
    // lost. Chunks that do not appear verbatim stay offset-less rather than
    // citing the wrong range.
    const offsets = locateChunkOffsets(params.content, chunks);
    chunks = chunks.map((chunk, index) => ({
      ...chunk,
      ...offsets[index],
    }));

    // Generate embeddings in batches. Provider failures are the most common
    // ingestion problem (invalid key, quota, retired model), so surface a
    // truncated message to admin callers instead of hiding it behind a 500.
    const batchSize = 20;
    const chunkRecords: Array<{ chunk: typeof chunks[0]; embedding: number[] }> = [];

    try {
      for (let i = 0; i < chunks.length; i += batchSize) {
        const batch = chunks.slice(i, i + batchSize);
        const texts = batch.map((c) => c.content);
        const embeddings = await this.embedder.generateEmbeddings(texts);
        for (let j = 0; j < batch.length; j++) {
          chunkRecords.push({ chunk: batch[j], embedding: embeddings[j] ?? [] });
        }
      }
    } catch (err) {
      await removeOrphan();
      return {
        documentId: "",
        title: params.title,
        chunkCount: 0,
        success: false,
        error: "embedding_failed",
        errorDetail: errorMessage(err),
      };
    }

    // Insert chunks with enriched metadata. Every embedding must match both the
    // provider's declared dimension and the database column dimension; a dropped
    // chunk means the document is not fully indexed.
    const validRecords = chunkRecords.filter(
      (r) =>
        r.embedding.length === this.embedder.dimensions &&
        r.embedding.length === EMBEDDING_DIMENSIONS,
    );
    if (validRecords.length === 0) {
      await removeOrphan();
      return {
        documentId: "",
        title: params.title,
        chunkCount: 0,
        success: false,
        error: "embedding_dimension_mismatch",
        errorDetail: `provider=${this.embedder.model} dims=${this.embedder.dimensions} expected=${EMBEDDING_DIMENSIONS}`,
      };
    }

    try {
      await db.insert(documentChunksTable).values(
        validRecords.map((r) => ({
          documentId: doc.id,
          sourceId: params.sourceId ?? null,
          index: r.chunk.index,
          content: r.chunk.content,
          contentPreview: r.chunk.content.slice(0, 200),
          section: r.chunk.section ?? null,
          heading: r.chunk.heading ?? null,
          wordCount: r.chunk.wordCount,
          startOffset: r.chunk.startOffset ?? null,
          endOffset: r.chunk.endOffset ?? null,
          embedding: r.embedding,
          metadata: {
            ...(r.chunk.metadata ?? {}),
            // Enrich with context metadata for retrieval filtering
            category: params.category ?? "general",
            documentType: params.documentType ?? "text",
            organization: params.organization,
            sourceType: params.metadata?.sourceType ?? "uploaded",
            chunkPosition: r.chunk.index / Math.max(chunks.length - 1, 1),
            totalChunks: chunks.length,
          } as Record<string, unknown>,
          tags: params.tags ?? [],
        })),
      );
    } catch (err) {
      await removeOrphan();
      return {
        documentId: "",
        title: params.title,
        chunkCount: 0,
        success: false,
        error: "chunk_persist_failed",
        errorDetail: errorMessage(err),
      };
    }

    // Update document. Only a document whose every chunk was persisted counts
    // as indexed.
    const fullyIndexed = validRecords.length === chunks.length;
    await db.update(medicalDocumentsTable)
      .set({ isIndexed: fullyIndexed, chunkCount: validRecords.length })
      .where(eq(medicalDocumentsTable.id, doc.id));

    return {
      documentId: doc.id,
      title: params.title,
      chunkCount: validRecords.length,
      success: fullyIndexed,
      ...(fullyIndexed
        ? {}
        : {
            error:
              validRecords.length === 0
                ? "embedding_dimension_mismatch"
                : "chunks_dropped",
          }),
    };
  }

  async syncFromProviders(): Promise<IngestionResult[]> {
    const results: IngestionResult[] = [];
    const providers = getActiveProviders();

    for (const provider of providers) {
      try {
        const docs = await fetchFromProvider(provider);
        for (const docMeta of docs) {
          const content = await provider.fetchDocumentContent(docMeta);
          const result = await this.ingestDocument({
            sourceId: undefined,
            title: docMeta.title,
            organization: provider.organization,
            content,
            category: docMeta.category,
            publicationDate: docMeta.publicationDate,
            version: docMeta.version,
            tags: docMeta.tags,
            url: docMeta.url,
            metadata: docMeta.metadata,
            sourceStatus: "cleared",
          });
          results.push(result);
        }
      } catch (err) {
        results.push({
          documentId: "",
          title: `${provider.name} sync`,
          chunkCount: 0,
          success: false,
          error: String(err),
        });
      }
    }

    return results;
  }

  async reIndexDocument(documentId: string): Promise<IngestionResult | null> {
    const [doc] = await db
      .select()
      .from(medicalDocumentsTable)
      .where(eq(medicalDocumentsTable.id, documentId))
      .limit(1);

    if (!doc || !doc.rawContent) return null;

    // Delete old chunks
    await db.delete(documentChunksTable)
      .where(eq(documentChunksTable.documentId, documentId));

    return this.ingestDocument({
      sourceId: doc.sourceId ?? undefined,
      title: doc.title,
      organization: doc.organization,
      content: doc.rawContent,
      category: doc.category ?? undefined,
      documentType: doc.documentType ?? undefined,
      publicationDate: doc.publicationDate ?? undefined,
      version: doc.version ?? undefined,
      tags: doc.tags ?? [],
      url: doc.url ?? undefined,
      metadata: doc.metadata as Record<string, unknown> | undefined,
      sourceStatus: (doc.sourceStatus as SourceStatus | undefined) ?? "synthetic",
      reuseDocumentId: documentId,
    });
  }

  async reIndexAll(): Promise<IngestionResult[]> {
    const docs = await db
      .select()
      .from(medicalDocumentsTable)
      .where(eq(medicalDocumentsTable.isArchived, false));

    const results: IngestionResult[] = [];
    for (const doc of docs) {
      const result = await this.reIndexDocument(doc.id);
      results.push(
        result ?? {
          documentId: doc.id,
          title: doc.title,
          chunkCount: 0,
          success: false,
          error: "missing_raw_content",
        },
      );
    }
    return results;
  }

  async deleteDocument(documentId: string): Promise<void> {
    await db.delete(documentChunksTable)
      .where(eq(documentChunksTable.documentId, documentId));
    await db.update(medicalDocumentsTable)
      .set({ isArchived: true })
      .where(eq(medicalDocumentsTable.id, documentId));
  }

  async getDocumentStats(): Promise<{
    totalDocuments: number;
    totalChunks: number;
    indexedDocuments: number;
    uniqueSources: number;
  }> {
    const [docCount] = await db
      .select({ value: count() })
      .from(medicalDocumentsTable)
      .where(eq(medicalDocumentsTable.isArchived, false));

    const [chunkCount] = await db
      .select({ value: count() })
      .from(documentChunksTable);

    const [indexedCount] = await db
      .select({ value: count() })
      .from(medicalDocumentsTable)
      .where(and(eq(medicalDocumentsTable.isIndexed, true), eq(medicalDocumentsTable.isArchived, false)));

    const [sourceCount] = await db
      .select({ value: count() })
      .from(knowledgeSourcesTable)
      .where(eq(knowledgeSourcesTable.isActive, true));

    return {
      totalDocuments: Number(docCount?.value ?? 0),
      totalChunks: Number(chunkCount?.value ?? 0),
      indexedDocuments: Number(indexedCount?.value ?? 0),
      uniqueSources: Number(sourceCount?.value ?? 0),
    };
  }
}
