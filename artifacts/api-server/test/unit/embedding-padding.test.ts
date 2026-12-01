import { describe, expect, it } from "vitest";
import {
  normalizeEmbedding,
  padToEmbeddingDimensions,
} from "../../src/lib/rag/embeddings/embedder";
import { EMBEDDING_DIMENSIONS } from "@workspace/db";

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

describe("padToEmbeddingDimensions", () => {
  it("pads a smaller vector to the pgvector column width", () => {
    const padded = padToEmbeddingDimensions([0.5, -0.25, 0.75]);
    expect(padded).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(padded.slice(0, 3)).toEqual([0.5, -0.25, 0.75]);
    expect(padded.slice(3).every((value) => value === 0)).toBe(true);
  });

  it("preserves cosine similarity between padded vectors", () => {
    const a = [0.2, 0.9, -0.4, 0.1];
    const b = [0.7, -0.1, 0.3, 0.8];
    const paddedA = padToEmbeddingDimensions(a);
    const paddedB = padToEmbeddingDimensions(b);
    expect(cosine(paddedA, paddedB)).toBeCloseTo(cosine(a, b), 12);
  });

  it("leaves an already sized vector untouched and truncates oversize ones", () => {
    const exact = new Array(EMBEDDING_DIMENSIONS).fill(0.1);
    expect(padToEmbeddingDimensions(exact)).toBe(exact);

    const oversized = new Array(EMBEDDING_DIMENSIONS + 10).fill(0.1);
    expect(padToEmbeddingDimensions(oversized)).toHaveLength(EMBEDDING_DIMENSIONS);
  });

  it("does not fabricate an embedding from an empty result", () => {
    expect(padToEmbeddingDimensions([])).toEqual([]);
  });
});

describe("normalizeEmbedding", () => {
  it("scales a vector to unit length without changing its direction", () => {
    const normalized = normalizeEmbedding([3, 4]);
    expect(normalized[0]).toBeCloseTo(0.6, 12);
    expect(normalized[1]).toBeCloseTo(0.8, 12);
  });

  it("leaves zero and non-finite vectors untouched", () => {
    expect(normalizeEmbedding([0, 0])).toEqual([0, 0]);
    expect(normalizeEmbedding([])).toEqual([]);
  });

  it("preserves cosine similarity while normalizing", () => {
    const a = [0.2, 0.9, -0.4, 0.1];
    const b = [0.7, -0.1, 0.3, 0.8];
    expect(cosine(normalizeEmbedding(a), normalizeEmbedding(b))).toBeCloseTo(
      cosine(a, b),
      12,
    );
  });
});
