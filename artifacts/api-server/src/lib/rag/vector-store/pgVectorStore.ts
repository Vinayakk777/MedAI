import { db, documentChunksTable, medicalDocumentsTable, knowledgeSourcesTable } from "@workspace/db";
import { sql, eq, and, inArray, count } from "drizzle-orm";
import { BaseVectorStore } from "./vectorStore";
import { VectorSearchQuery, VectorSearchResult } from "../types";

function toOptionalInt(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export class PgVectorStore extends BaseVectorStore {
  readonly name = "pgvector";
  /** Last vector-search failure, exposed for admin diagnostics. */
  lastError: string | null = null;

  async ensureCollection(): Promise<void> {
    try {
      await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);
    } catch {
      // Extension may already exist or not be available
    }
  }

  async insertChunk(chunk: any, embedding: number[]): Promise<void> {
    await db.insert(documentChunksTable).values({
      ...chunk,
      embedding: embedding as any,
    });
  }

  async insertChunks(chunks: Array<{ chunk: any; embedding: number[] }>): Promise<void> {
    if (chunks.length === 0) return;
    const batchSize = 100;
    for (let i = 0; i < chunks.length; i += batchSize) {
      const batch = chunks.slice(i, i + batchSize);
      await db.insert(documentChunksTable).values(
        batch.map(({ chunk, embedding }) => ({
          ...chunk,
          embedding: embedding as any,
        })),
      );
    }
  }

  async search(query: VectorSearchQuery): Promise<VectorSearchResult[]> {
    this.lastError = null;
    const topK = query.topK ?? 10;
    const minScore = query.minScore ?? 0.5;
    const embedding = query.embedding;
    const embeddingStr = `[${embedding.join(",")}]`;

    // Build filter conditions. Governance: documents marked `pending` are not
    // retrieval evidence even if they still have chunks from an earlier index.
    // A subquery (rather than a JOIN) keeps unqualified filter columns bound to
    // `document_chunks`, so dynamic filters cannot become ambiguous.
    const conditions: ReturnType<typeof sql>[] = [
      sql`NOT EXISTS (
        SELECT 1 FROM medical_documents md
        WHERE md.id = dc.document_id AND md.source_status = 'pending'
      )`,
    ];

    if (query.filters && query.filters.length > 0) {
      for (const filter of query.filters) {
        switch (filter.operator) {
          case "eq":
            conditions.push(sql`${sql.identifier(filter.field)} = ${filter.value}`);
            break;
          case "neq":
            conditions.push(sql`${sql.identifier(filter.field)} != ${filter.value}`);
            break;
          case "in": {
            const vals = filter.value as unknown[];
            conditions.push(sql`${sql.identifier(filter.field)} = ANY(${vals})`);
            break;
          }
          case "contains":
            conditions.push(sql`${sql.identifier(filter.field)} @> ${filter.value}`);
            break;
        }
      }
    }

    const whereClause = conditions.length > 0
      ? sql`WHERE ${sql.join(conditions, sql` AND `)}`
      : sql``;

    try {
      const results = await db.execute(sql`
        SELECT
          dc.id as "chunkId",
          dc.document_id as "documentId",
          dc.source_id as "sourceId",
          dc.content,
          dc.content_preview as "contentPreview",
          dc.section,
          dc.heading,
          dc.start_offset as "startOffset",
          dc.end_offset as "endOffset",
          dc.metadata,
          1 - (dc.embedding <=> ${embeddingStr}::vector) as "score"
        FROM document_chunks dc
        ${whereClause}
        ORDER BY dc.embedding <=> ${embeddingStr}::vector ASC
        LIMIT ${topK}
      `);

      const rows = results.rows ?? results ?? [];
      return (rows as any[])
        .filter((r) => Number(r.score) >= minScore)
        .map((r) => ({
          chunkId: String(r.chunkId),
          documentId: String(r.documentId),
          sourceId: r.sourceId ? String(r.sourceId) : undefined,
          content: String(r.content),
          contentPreview: r.contentPreview ? String(r.contentPreview) : undefined,
          section: r.section ? String(r.section) : undefined,
          heading: r.heading ? String(r.heading) : undefined,
          startOffset: toOptionalInt(r.startOffset),
          endOffset: toOptionalInt(r.endOffset),
          score: Number(r.score),
          metadata: r.metadata ? (typeof r.metadata === "string" ? JSON.parse(r.metadata) : r.metadata) : undefined,
        }));
    } catch (err) {
      // When pgvector is unavailable we cannot compute relevance. Returning
      // arbitrary rows with a synthetic score would present unrelated chunks
      // as retrieved medical evidence, so degrade to an empty result set.
      // Log it: a swallowed dimension mismatch looks exactly like "no matches".
      console.warn(
        "[rag] vector search failed:",
        err instanceof Error ? err.message : String(err),
      );
      this.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 400);
      return [];
    }
  }

  async deleteChunk(chunkId: string): Promise<void> {
    await db.delete(documentChunksTable)
      .where(eq(documentChunksTable.id, chunkId));
  }

  async deleteDocumentChunks(documentId: string): Promise<void> {
    await db.delete(documentChunksTable)
      .where(eq(documentChunksTable.documentId, documentId));
  }

  async count(): Promise<number> {
    const [result] = await db
      .select({ value: count() })
      .from(documentChunksTable);
    return Number(result?.value ?? 0);
  }
}
