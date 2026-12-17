import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import type {
  EmbeddingProvider,
  HybridSearchResult,
  VectorSearchQuery,
  VectorStore,
} from "../types";
import { fuseWithReciprocalRankFusion } from "./rrf";
import {
  DEFAULT_RETRIEVAL_CONFIG,
  type RetrievalFusion,
} from "./retrievalConfig";

/**
 * Question and connective words that should not be required to appear in a
 * retrieved chunk. Medical topic words are deliberately not included.
 */
const KEYWORD_STOPWORDS = new Set([
  "the", "and", "but", "for", "with", "without", "from", "into", "onto",
  "over", "under", "between", "during", "after", "before", "while",
  "what", "when", "where", "which", "who", "whom", "whose", "why", "how",
  "does", "did", "doing", "done", "is", "are", "was", "were", "be", "been",
  "being", "am", "has", "have", "had", "having", "can", "could", "should",
  "would", "will", "shall", "may", "might", "must", "about", "than",
  "then", "there", "their", "they", "them", "this", "that", "these",
  "those", "your", "you", "our", "ours", "we", "its", "it", "his", "her",
  "him", "she", "he", "all", "any", "both", "each", "few", "more", "most",
  "other", "some", "such", "only", "own", "same", "too", "very", "just",
  "also", "not", "nor", "so", "if", "as", "at", "by", "in", "of", "on",
  "to", "up", "out", "off", "again", "further", "once", "here", "say",
  "says", "said", "tell", "explain", "describe", "give", "get", "got",
  "make", "made", "know", "need", "want", "like", "please", "recent",
  "recently", "research", "studies", "study", "evidence", "information",
  "summary", "summarize", "summarise", "overview", "generally", "linked",
  "linking", "link", "find", "show", "shows", "shown",
]);

interface BranchResult {
  chunkId: string;
  documentId: string;
  sourceId?: string;
  content: string;
  contentPreview?: string;
  section?: string;
  heading?: string;
  startOffset?: number;
  endOffset?: number;
  score: number;
  metadata?: Record<string, unknown>;
}

export interface HybridSearchParams {
  query: string;
  topK?: number;
  filters?: VectorSearchQuery["filters"];
  fusion?: RetrievalFusion;
  candidateMultiplier?: number;
  rrfK?: number;
  semanticWeight?: number;
  keywordWeight?: number;
  minCombinedScore?: number;
  minSemanticScore?: number;
  minKeywordScore?: number;
}

/**
 * Hybrid retrieval over pgvector (semantic) and PostgreSQL full-text search
 * (keyword).
 *
 * The branches are isolated with `Promise.allSettled`, so a failing or empty
 * branch does not take down the other. When both contribute, the ranked lists
 * are fused with weighted score fusion by default, matching the production
 * behavior that shipped before RRF was evaluated. Reciprocal Rank Fusion is
 * available via `fusion: "rrf"`.
 * If both branches are empty and one actually failed, the failure propagates so
 * `RagEngine` can use its existing retry and no-evidence fallback.
 */
export class HybridSearchEngine {
  private vectorStore: VectorStore;
  private embedder: EmbeddingProvider | null;

  constructor(vectorStore: VectorStore, embedder: EmbeddingProvider | null) {
    this.vectorStore = vectorStore;
    this.embedder = embedder;
  }

  async search(params: HybridSearchParams): Promise<HybridSearchResult[]> {
    const topK = Math.max(1, params.topK ?? 10);
    const fusion = params.fusion ?? DEFAULT_RETRIEVAL_CONFIG.fusion;
    const candidateMultiplier =
      params.candidateMultiplier ?? DEFAULT_RETRIEVAL_CONFIG.candidateMultiplier;
    const candidateTopK = Math.max(topK, Math.ceil(topK * candidateMultiplier));
    const minSemanticScore = params.minSemanticScore ?? 0;
    const minKeywordScore = params.minKeywordScore ?? 0;

    // Run both branches in parallel. `allSettled` ensures one failing branch
    // cannot take down the other. Without an embedding provider the semantic
    // branch is disabled (not failed): keyword retrieval still works.
    const [semanticOutcome, keywordOutcome] = await Promise.allSettled([
      this.embedder
        ? this.semanticSearch(params.query, candidateTopK, params.filters)
        : Promise.resolve<BranchResult[]>([]),
      this.keywordSearch(params.query, candidateTopK, params.filters),
    ]);

    const semanticResults =
      semanticOutcome.status === "fulfilled" ? semanticOutcome.value : [];
    const keywordResults =
      keywordOutcome.status === "fulfilled" ? keywordOutcome.value : [];

    const filteredSemantic = semanticResults.filter(
      (result) => result.score >= minSemanticScore,
    );
    const filteredKeyword = keywordResults.filter(
      (result) => result.score >= minKeywordScore,
    );

    if (filteredSemantic.length === 0 && filteredKeyword.length === 0) {
      // Preserve the engine's existing failure semantics: if a branch actually
      // threw and the surviving branch has nothing, let the caller retry/fall
      // back rather than silently reporting "no evidence".
      if (semanticOutcome.status === "rejected") {
        throw semanticOutcome.reason;
      }
      if (keywordOutcome.status === "rejected") {
        throw keywordOutcome.reason;
      }
      return [];
    }

    // Rank each branch before fusion so every result carries where it came
    // from, even when only one branch produced candidates.
    const semanticHybrid = filteredSemantic.map((result, index) =>
      toSemanticHybrid(result, index + 1),
    );
    const keywordHybrid = filteredKeyword.map((result, index) =>
      toKeywordHybrid(result, index + 1),
    );

    if (fusion === "rrf") {
      // Single-branch degradation: keep the surviving branch's calibrated
      // score instead of inventing an RRF score for a one-item list.
      if (keywordHybrid.length === 0) {
        return finalizeRanks(
          semanticHybrid.sort(compareSemantic).slice(0, topK),
        );
      }
      if (semanticHybrid.length === 0) {
        return finalizeRanks(
          normalizeKeywordOnlyScores(keywordHybrid)
            .sort(compareKeyword)
            .slice(0, topK),
        );
      }

      return fuseWithReciprocalRankFusion(semanticHybrid, keywordHybrid, {
        k: params.rrfK ?? DEFAULT_RETRIEVAL_CONFIG.rrfK,
        semanticWeight:
          params.semanticWeight ?? DEFAULT_RETRIEVAL_CONFIG.semanticWeight,
        keywordWeight:
          params.keywordWeight ?? DEFAULT_RETRIEVAL_CONFIG.keywordWeight,
      }).slice(0, topK);
    }

    // Keyword-only degradation for weighted fusion. Multiplying a keyword
    // score by `keywordWeight` (0.3) and then applying the combined-score floor
    // would discard every result, so a semantic outage (expired embedding key,
    // provider quota) silently became "no evidence". Keep the calibrated
    // keyword scores instead; they are already normalised to 0..1.
    if (semanticHybrid.length === 0) {
      return finalizeRanks(
        normalizeKeywordOnlyScores(keywordHybrid)
          .sort(compareKeyword)
          .slice(0, topK),
      );
    }

    return this.fuseWeighted(semanticHybrid, keywordHybrid, {
      semanticWeight:
        params.semanticWeight ?? DEFAULT_RETRIEVAL_CONFIG.semanticWeight,
      keywordWeight:
        params.keywordWeight ?? DEFAULT_RETRIEVAL_CONFIG.keywordWeight,
      minCombinedScore:
        params.minCombinedScore ?? DEFAULT_RETRIEVAL_CONFIG.minCombinedScore,
      topK,
    });
  }

  /**
   * Branch-level diagnostic. Runs each retrieval branch independently and
   * reports the error text (if any) alongside the fused result count, so a
   * semantic outage is distinguishable from "no relevant chunks".
   */
  async diagnose(params: HybridSearchParams): Promise<{
    semantic: { status: string; count: number; error?: string };
    keyword: { status: string; count: number; error?: string };
    fused: number;
    /** Per-result scores and ranks, for admin retrieval diagnostics. */
    results: Array<{
      chunkId: string;
      documentId: string;
      semanticScore: number;
      keywordScore: number;
      combinedScore: number;
      semanticRank?: number;
      keywordRank?: number;
      hybridRank?: number;
      startOffset?: number;
      endOffset?: number;
      section?: string;
    }>;
  }> {
    const topK = Math.max(1, params.topK ?? 10);
    const semanticEnabled = this.embedder !== null;
    const [semanticOutcome, keywordOutcome] = await Promise.allSettled([
      semanticEnabled
        ? this.semanticSearch(params.query, topK, params.filters)
        : Promise.resolve<BranchResult[]>([]),
      this.keywordSearch(params.query, topK, params.filters),
    ]);
    const fused = await this.search(params).catch(() => []);

    return {
      semantic: !semanticEnabled
        ? { status: "disabled", count: 0 }
        : semanticOutcome.status === "fulfilled"
          ? { status: "ok", count: semanticOutcome.value.length }
          : {
              status: "error",
              count: 0,
              error: String(semanticOutcome.reason).slice(0, 400),
            },
      keyword:
        keywordOutcome.status === "fulfilled"
          ? { status: "ok", count: keywordOutcome.value.length }
          : {
              status: "error",
              count: 0,
              error: String(keywordOutcome.reason).slice(0, 400),
            },
      fused: fused.length,
      results: fused.map((result) => ({
        chunkId: result.chunkId,
        documentId: result.documentId,
        semanticScore: result.semanticScore,
        keywordScore: result.keywordScore,
        combinedScore: result.combinedScore,
        semanticRank: result.semanticRank,
        keywordRank: result.keywordRank,
        hybridRank: result.hybridRank,
        startOffset: result.startOffset,
        endOffset: result.endOffset,
        section: result.section,
      })),
    };
  }

  /**
   * Weighted score fusion retained for the pre-RRF baseline. Duplicate chunk
   * IDs are merged once and ordered deterministically.
   */
  private fuseWeighted(
    semanticResults: HybridSearchResult[],
    keywordResults: HybridSearchResult[],
    options: {
      semanticWeight: number;
      keywordWeight: number;
      minCombinedScore: number;
      topK: number;
    },
  ): HybridSearchResult[] {
    const merged = new Map<string, HybridSearchResult>();

    for (const result of semanticResults) {
      merged.set(result.chunkId, { ...result });
    }

    for (const result of keywordResults) {
      const existing = merged.get(result.chunkId);
      if (existing) {
        existing.semanticScore = Math.max(
          existing.semanticScore,
          result.semanticScore,
        );
        existing.keywordScore = Math.max(
          existing.keywordScore,
          result.keywordScore,
        );
        existing.combinedScore =
          existing.semanticScore * options.semanticWeight +
          existing.keywordScore * options.keywordWeight;
        existing.sourceId ??= result.sourceId;
        existing.contentPreview ??= result.contentPreview;
        existing.section ??= result.section;
        existing.heading ??= result.heading;
        existing.startOffset ??= result.startOffset;
        existing.endOffset ??= result.endOffset;
        existing.metadata ??= result.metadata;
        existing.semanticRank = minRank(
          existing.semanticRank,
          result.semanticRank,
        );
        existing.keywordRank = minRank(existing.keywordRank, result.keywordRank);
      } else {
        merged.set(result.chunkId, {
          ...result,
          combinedScore: result.keywordScore * options.keywordWeight,
        });
      }
    }

    const ranked = [...merged.values()]
      .filter((result) => result.combinedScore >= options.minCombinedScore)
      .sort(
        (a, b) =>
          b.combinedScore - a.combinedScore ||
          a.chunkId.localeCompare(b.chunkId),
      )
      .slice(0, options.topK);

    return finalizeRanks(ranked);
  }

  private async semanticSearch(
    query: string,
    topK: number,
    filters?: VectorSearchQuery["filters"],
  ): Promise<BranchResult[]> {
    if (!this.embedder) return [];
    const embedding = await this.embedder.generateEmbedding(query);
    const results = await this.vectorStore.search({
      embedding,
      topK,
      minScore: 0,
      filters,
    });
    // Stores are expected to return ranked results, but sorting here makes the
    // RRF ranks deterministic even for a custom or fixture store.
    return [...results].sort(
      (a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId),
    );
  }

  private async keywordSearch(
    query: string,
    topK: number,
    filters?: VectorSearchQuery["filters"],
  ): Promise<BranchResult[]> {
    const terms = this.queryTerms(query);

    if (terms.length === 0) return [];

    const metadataWhere = this.buildMetadataWhere(filters);

    const run = async (operator: "&" | "|"): Promise<BranchResult[]> => {
      const tsquery = terms.map((t) => `${t}:*`).join(` ${operator} `);

      const results = await db.execute(sql`
        SELECT
          dc.id,
          dc.document_id,
          dc.source_id,
          dc.content,
          dc.content_preview,
          dc.section,
          dc.heading,
          dc.start_offset,
          dc.end_offset,
          dc.metadata,
          ts_rank(to_tsvector('english', dc.content), to_tsquery('english', ${tsquery})) as rank
        FROM document_chunks dc
        WHERE to_tsvector('english', dc.content) @@ to_tsquery('english', ${tsquery})
          AND NOT EXISTS (
            SELECT 1 FROM medical_documents md
            WHERE md.id = dc.document_id AND md.source_status = 'pending'
          )
        ${metadataWhere}
        ORDER BY rank DESC, dc.id ASC
        LIMIT ${topK}
      `);

      const rows = results.rows ?? results ?? [];
      return (rows as any[])
        .map((r) => ({
          chunkId: String(r.id),
          documentId: String(r.document_id),
          sourceId: r.source_id ? String(r.source_id) : undefined,
          content: String(r.content),
          contentPreview: r.content_preview ? String(r.content_preview) : undefined,
          section: r.section ? String(r.section) : undefined,
          heading: r.heading ? String(r.heading) : undefined,
          startOffset: toOptionalInt(r.start_offset),
          endOffset: toOptionalInt(r.end_offset),
          score: Math.min(Number(r.rank ?? 0) / 10, 1),
          metadata: r.metadata
            ? typeof r.metadata === "string"
              ? JSON.parse(r.metadata)
              : r.metadata
            : undefined,
        }))
        .sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId));
    };

    try {
      // All terms must occur for a strong match. Natural-language questions
      // rarely satisfy that (every question word would have to appear in one
      // chunk), so when the strict query finds nothing, retry with any-term
      // matching. This keeps keyword retrieval useful during an embedding
      // outage instead of reporting "no evidence" for every long question.
      const strict = await run("&");
      if (strict.length > 0 || terms.length <= 1) return strict;
      return await run("|");
    } catch {
      // Fallback: simple ILIKE search, still filtered and deterministic.
      return this.simpleKeywordSearch(query, topK, filters);
    }
  }

  /**
   * Extract searchable terms from a natural-language question.
   *
   * Question and connective words are dropped; without this, a strict
   * full-text query requires "what", "does" and "about" to appear in the
   * same chunk as the medical topic.
   */
  private queryTerms(query: string): string[] {
    return query
      .replace(/[^a-zA-Z0-9\s]/g, " ")
      .split(/\s+/)
      .map((t) => t.toLowerCase())
      .filter((t) => t.length > 2 && !KEYWORD_STOPWORDS.has(t));
  }

  private async simpleKeywordSearch(
    query: string,
    topK: number,
    filters?: VectorSearchQuery["filters"],
  ): Promise<BranchResult[]> {
    const terms = query.split(/\s+/).filter((t) => t.length > 2);
    if (terms.length === 0) return [];

    const contentConditions = terms.map(
      (term) => sql`dc.content ILIKE ${`%${term}%`}`,
    );
    const metadataWhere = this.buildMetadataWhere(filters);

    try {
      const results = await db.execute(sql`
        SELECT
          dc.id,
          dc.document_id,
          dc.source_id,
          dc.content,
          dc.content_preview,
          dc.section,
          dc.heading,
          dc.start_offset,
          dc.end_offset,
          dc.metadata
        FROM document_chunks dc
        WHERE (${sql.join(contentConditions, sql` OR `)})
          AND NOT EXISTS (
            SELECT 1 FROM medical_documents md
            WHERE md.id = dc.document_id AND md.source_status = 'pending'
          )
        ${metadataWhere}
        ORDER BY dc.id ASC
        LIMIT ${topK}
      `);

      const rows = results.rows ?? results ?? [];
      return (rows as any[])
        .map((r) => ({
          chunkId: String(r.id),
          documentId: String(r.document_id),
          sourceId: r.source_id ? String(r.source_id) : undefined,
          content: String(r.content),
          contentPreview: r.content_preview ? String(r.content_preview) : undefined,
          section: r.section ? String(r.section) : undefined,
          heading: r.heading ? String(r.heading) : undefined,
          startOffset: toOptionalInt(r.start_offset),
          endOffset: toOptionalInt(r.end_offset),
          score: 0.5,
          metadata: r.metadata
            ? typeof r.metadata === "string"
              ? JSON.parse(r.metadata)
              : r.metadata
            : undefined,
        }))
        .sort((a, b) => a.chunkId.localeCompare(b.chunkId));
    } catch {
      return [];
    }
  }

  /**
   * Build metadata JSONB predicates from vector filters.
   *
   * Field names are restricted to identifier characters and values are bound
   * as SQL parameters, so filter input cannot alter the query shape.
   */
  private buildMetadataWhere(
    filters?: VectorSearchQuery["filters"],
  ): ReturnType<typeof sql> {
    if (!filters || filters.length === 0) return sql``;

    const conditions: Array<ReturnType<typeof sql>> = [];
    for (const filter of filters) {
      if (!/^[A-Za-z0-9_]+$/.test(filter.field)) continue;

      if (filter.operator === "eq") {
        conditions.push(
          sql`dc.metadata->>${filter.field} = ${String(filter.value)}`,
        );
      } else if (filter.operator === "in" && Array.isArray(filter.value)) {
        const values = filter.value.map((value) => String(value));
        if (values.length > 0) {
          conditions.push(
            sql`dc.metadata->>${filter.field} = ANY(${values})`,
          );
        }
      }
    }

    if (conditions.length === 0) return sql``;
    return sql` AND ${sql.join(conditions, sql` AND `)}`;
  }
}

function toSemanticHybrid(
  result: BranchResult,
  rank: number,
): HybridSearchResult {
  const { score, ...rest } = result;
  return {
    ...rest,
    semanticScore: score,
    keywordScore: 0,
    combinedScore: score,
    semanticRank: rank,
  };
}

function toKeywordHybrid(
  result: BranchResult,
  rank: number,
): HybridSearchResult {
  const { score, ...rest } = result;
  return {
    ...rest,
    semanticScore: 0,
    keywordScore: score,
    combinedScore: score,
    keywordRank: rank,
  };
}

/**
 * PostgreSQL `ts_rank` values for natural-language queries are typically small
 * (around 0.01-0.2), not the 0..10 range the old `/10` mapping assumed. When
 * keyword search is the only surviving branch, normalize relative to the best
 * match so the strongest hit scores 1.0 and downstream re-ranking and the
 * evidence abstention floor behave as they do for semantic results.
 * Existing 0..1 calibrated scores (e.g. top rank 10 -> 1) are unchanged.
 */
function normalizeKeywordOnlyScores(
  results: HybridSearchResult[],
): HybridSearchResult[] {
  let maxScore = 0;
  for (const result of results) {
    if (result.keywordScore > maxScore) maxScore = result.keywordScore;
  }
  if (!(maxScore > 0) || maxScore === 1) return results;
  return results.map((result) => {
    const normalized = Math.max(
      0,
      Math.min(result.keywordScore / maxScore, 1),
    );
    return {
      ...result,
      keywordScore: normalized,
      combinedScore: normalized,
    };
  });
}

function compareSemantic(a: HybridSearchResult, b: HybridSearchResult): number {
  return b.semanticScore - a.semanticScore || a.chunkId.localeCompare(b.chunkId);
}

function compareKeyword(a: HybridSearchResult, b: HybridSearchResult): number {
  return b.keywordScore - a.keywordScore || a.chunkId.localeCompare(b.chunkId);
}

/** Assign the 1-based position in the final list returned to callers. */
function finalizeRanks(results: HybridSearchResult[]): HybridSearchResult[] {
  return results.map((result, index) => ({
    ...result,
    hybridRank: index + 1,
  }));
}

function minRank(a?: number, b?: number): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function toOptionalInt(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
