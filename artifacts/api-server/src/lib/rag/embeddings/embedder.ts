import { OpenAIEmbeddings } from "@langchain/openai";
import { EMBEDDING_DIMENSIONS } from "@workspace/db";
import { EmbeddingProvider } from "../types";
import { createHash } from "crypto";

/**
 * The pgvector columns are fixed at `EMBEDDING_DIMENSIONS` (1536). Smaller
 * providers (Google 768, HuggingFace 384) are zero-padded to that width.
 *
 * Padding does not change cosine similarity: the extra dimensions contribute
 * nothing to the dot product or to either vector's norm, so ranking is
 * identical to comparing the original vectors.
 */
export function padToEmbeddingDimensions(values: number[]): number[] {
  if (values.length === EMBEDDING_DIMENSIONS) return values;
  if (values.length > EMBEDDING_DIMENSIONS) return values.slice(0, EMBEDDING_DIMENSIONS);
  if (values.length === 0) return values;
  return values.concat(new Array(EMBEDDING_DIMENSIONS - values.length).fill(0));
}

/**
 * L2-normalizes an embedding. Gemini's docs require manual normalization when
 * requesting a truncated dimensionality (`gemini-embedding-001`), and it also
 * keeps mixed-provider vectors on the same scale.
 */
export function normalizeEmbedding(values: number[]): number[] {
  let norm = 0;
  for (const value of values) norm += value * value;
  norm = Math.sqrt(norm);
  if (!Number.isFinite(norm) || norm === 0) return values;
  return values.map((value) => value / norm);
}

// ─── Google AI Free Embedding Provider ───

export class GoogleAIEmbedder implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions = EMBEDDING_DIMENSIONS;
  private apiKey: string;

  constructor(params?: { apiKey?: string; model?: string }) {
    // `text-embedding-004` (and `embedding-001`) were retired and now return
    // 404 NOT_FOUND. `gemini-embedding-001` is the current stable model and
    // supports `outputDimensionality`, so it can emit 1536 dims directly.
    this.model =
      params?.model ?? process.env.GOOGLE_EMBEDDING_MODEL ?? "gemini-embedding-001";
    this.apiKey = params?.apiKey ?? process.env.GOOGLE_AI_API_KEY ?? "";
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const cleaned = text.replace(/\s+/g, " ").trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:embedContent?key=${this.apiKey}`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: `models/${this.model}`,
        content: { parts: [{ text: cleaned }] },
        // Match the pgvector column width exactly.
        outputDimensionality: EMBEDDING_DIMENSIONS,
      }),
    });
    if (!response.ok) {
      throw new Error(`Google AI embedding failed: ${response.status} ${await response.text()}`);
    }
    const data = (await response.json()) as any;
    const values = Array.isArray(data?.embedding?.values) ? data.embedding.values : [];
    return padToEmbeddingDimensions(normalizeEmbedding(values));
  }

  async generateEmbeddings(batch: string[]): Promise<number[][]> {
    const results: number[][] = [];
    for (let i = 0; i < batch.length; i += 5) {
      const chunk = batch.slice(i, i + 5);
      const embeddings = await Promise.all(chunk.map((t) => this.generateEmbedding(t)));
      results.push(...embeddings);
      if (i + 5 < batch.length) await new Promise((r) => setTimeout(r, 200));
    }
    return results;
  }
}

// ─── Hugging Face Free Embedding Provider ───

export class HuggingFaceEmbedder implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions = EMBEDDING_DIMENSIONS;
  private apiUrl: string;

  constructor(params?: { model?: string }) {
    this.model = params?.model ?? "sentence-transformers/all-MiniLM-L6-v2";
    this.dimensions = EMBEDDING_DIMENSIONS;
    this.apiUrl = `https://api-inference.huggingface.co/pipeline/feature-extraction/${this.model}`;
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const cleaned = text.replace(/\s+/g, " ").trim();
    const response = await fetch(this.apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inputs: cleaned }),
    });
    if (!response.ok) {
      throw new Error(`HuggingFace embedding failed: ${response.status} ${await response.text()}`);
    }
    const data = await response.json();
    // HF returns flat array or array of arrays; normalize to number[]
    if (Array.isArray(data) && typeof data[0] === "number") {
      return padToEmbeddingDimensions(data);
    }
    if (Array.isArray(data) && Array.isArray(data[0])) {
      return padToEmbeddingDimensions(data[0]);
    }
    return [];
  }

  async generateEmbeddings(batch: string[]): Promise<number[][]> {
    const results: number[][] = [];
    // Process in small batches to avoid rate limits
    for (let i = 0; i < batch.length; i += 5) {
      const chunk = batch.slice(i, i + 5);
      const embeddings = await Promise.all(chunk.map((t) => this.generateEmbedding(t)));
      results.push(...embeddings);
      // Small delay between batches
      if (i + 5 < batch.length) await new Promise((r) => setTimeout(r, 200));
    }
    return results;
  }
}

// ─── OpenAI Embedding Provider ───

/**
 * Adapter over LangChain's `OpenAIEmbeddings`.
 *
 * MedAI keeps the `EmbeddingProvider` contract (model name, declared
 * dimensions, batching) because ingestion rejects any embedding whose length
 * does not match `dimensions`, and the pgvector column is fixed at 1536.
 * LangChain performs the actual batching and API calls.
 */
export class OpenAIEmbedder implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  private embeddings: OpenAIEmbeddings;

  constructor(params?: { model?: string; dimensions?: number; apiKey?: string }) {
    this.model = params?.model ?? "text-embedding-3-small";
    this.dimensions = params?.dimensions ?? 1536;
    this.embeddings = new OpenAIEmbeddings({
      apiKey: params?.apiKey ?? process.env.OPENAI_API_KEY,
      model: this.model,
      dimensions: this.dimensions,
      batchSize: 2048,
      // MedAI normalizes whitespace itself before calling the provider.
      stripNewLines: false,
    });
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const cleaned = text.replace(/\s+/g, " ").trim();
    return this.embeddings.embedQuery(cleaned);
  }

  async generateEmbeddings(batch: string[]): Promise<number[][]> {
    const cleaned = batch.map((t) => t.replace(/\s+/g, " ").trim());
    if (cleaned.length === 0) return [];
    return this.embeddings.embedDocuments(cleaned);
  }
}

// ─── Embedding Cache (deduplicates by hash) ───

export class CachedEmbedder implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  private inner: EmbeddingProvider;
  private cache: Map<string, { embedding: number[]; expiresAt: number }>;

  constructor(inner: EmbeddingProvider, ttlMs: number = 3600000) {
    this.inner = inner;
    this.model = inner.model;
    this.dimensions = inner.dimensions;
    this.cache = new Map();
  }

  hash(text: string): string {
    return createHash("sha256").update(text).digest("hex");
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const key = this.hash(text);
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.embedding;
    }
    const embedding = await this.inner.generateEmbedding(text);
    this.cache.set(key, { embedding, expiresAt: Date.now() + 3600000 });
    return embedding;
  }

  async generateEmbeddings(batch: string[]): Promise<number[][]> {
    const results: number[][] = [];
    const uncached: Array<{ text: string; index: number }> = [];

    for (let i = 0; i < batch.length; i++) {
      const key = this.hash(batch[i]);
      const cached = this.cache.get(key);
      if (cached && cached.expiresAt > Date.now()) {
        results[i] = cached.embedding;
      } else {
        uncached.push({ text: batch[i], index: i });
      }
    }

    if (uncached.length > 0) {
      const texts = uncached.map((u) => u.text);
      const embeddings = await this.inner.generateEmbeddings(texts);
      for (let j = 0; j < uncached.length; j++) {
        const embedding = embeddings[j];
        if (embedding) {
          results[uncached[j].index] = embedding;
          this.cache.set(this.hash(uncached[j].text), {
            embedding,
            expiresAt: Date.now() + 3600000,
          });
        }
      }
    }

    return results;
  }

  clearCache(): void {
    this.cache.clear();
  }
}

// ─── Embedding Provider Registry ───

const embedderRegistry = new Map<string, EmbeddingProvider>();

export function registerEmbedder(name: string, embedder: EmbeddingProvider): void {
  embedderRegistry.set(name, embedder);
}

export function getEmbedder(name: string): EmbeddingProvider | undefined {
  return embedderRegistry.get(name);
}

/**
 * Build the configured embedding provider, or return `null` when no provider
 * key is set. Retrieval can still run in keyword-only mode in that case;
 * ingestion/admin callers that require embeddings use `createEmbedder()`.
 */
export function createOptionalEmbedder(): EmbeddingProvider | null {
  // Priority 1: OpenAI (if key provided)
  if (process.env.OPENAI_API_KEY) {
    console.log("[embedder] Using OpenAI embeddings (1536-dim)");
    const inner = new OpenAIEmbedder({ apiKey: process.env.OPENAI_API_KEY });
    return new CachedEmbedder(inner);
  }
  // Priority 2: Google AI (free, no credit card needed)
  if (process.env.GOOGLE_AI_API_KEY) {
    console.log("[embedder] Using Google AI embeddings (gemini-embedding-001, 1536-dim)");
    const inner = new GoogleAIEmbedder({ apiKey: process.env.GOOGLE_AI_API_KEY });
    return new CachedEmbedder(inner);
  }
  return null;
}

export function createEmbedder(): EmbeddingProvider {
  const embedder = createOptionalEmbedder();
  if (embedder) return embedder;
  throw new Error(
    "No embedding provider configured. Set GOOGLE_AI_API_KEY (free) or OPENAI_API_KEY."
  );
}
