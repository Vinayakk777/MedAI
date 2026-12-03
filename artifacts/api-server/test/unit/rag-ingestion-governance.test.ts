import { describe, expect, it } from "vitest";
import {
  formatCharacterRange,
  locateChunkOffsets,
} from "../../src/lib/rag/ingestion/offsets";
import {
  IngestionPipeline,
  normalizeSourceStatus,
} from "../../src/lib/rag/ingestion/pipeline";

const embedder = {
  model: "unit-test",
  dimensions: 768,
  async generateEmbedding() {
    return [] as number[];
  },
  async generateEmbeddings(texts: string[]) {
    return texts.map(() => [] as number[]);
  },
};

describe("locateChunkOffsets", () => {
  it("returns exact ranges for chunks that appear verbatim", () => {
    const text = "First paragraph.\nSecond paragraph.";
    const offsets = locateChunkOffsets(text, [
      { content: "First paragraph." },
      { content: "Second paragraph." },
    ]);

    expect(offsets).toEqual([
      { startOffset: 0, endOffset: 16 },
      { startOffset: 17, endOffset: 34 },
    ]);
    expect(formatCharacterRange(0, 16)).toBe("0–16");
  });

  it("locates an overlapping chunk that starts inside the previous chunk", () => {
    const text = "alpha beta gamma delta";
    const offsets = locateChunkOffsets(text, [
      { content: "alpha beta gamma" },
      { content: "beta gamma delta" },
    ]);

    expect(offsets[0]).toEqual({ startOffset: 0, endOffset: 16 });
    expect(offsets[1]).toEqual({ startOffset: 6, endOffset: 22 });
  });

  it("leaves offsets absent when the chunk is not an exact substring", () => {
    const offsets = locateChunkOffsets("alpha beta gamma", [
      { content: "alpha gamma" },
    ]);
    expect(offsets).toEqual([{}]);
  });

  it("rejects invalid character ranges in the display helper", () => {
    expect(formatCharacterRange(undefined, 5)).toBeUndefined();
    expect(formatCharacterRange(10, 10)).toBeUndefined();
    expect(formatCharacterRange(12, 5)).toBeUndefined();
  });
});

describe("ingestion source governance", () => {
  it("normalises known statuses and defaults omitted values to synthetic", () => {
    expect(normalizeSourceStatus(undefined)).toBe("synthetic");
    expect(normalizeSourceStatus("  CLEARED ")).toBe("cleared");
    expect(normalizeSourceStatus("pending")).toBe("pending");
    expect(normalizeSourceStatus("unknown")).toBeUndefined();
  });

  it("rejects a pending source before any embedding or database write", async () => {
    const pipeline = new IngestionPipeline(embedder);
    const result = await pipeline.ingestDocument({
      title: "Unreviewed source",
      organization: "Test",
      content: "Content that must not be indexed.",
      sourceStatus: "pending",
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe("source_status_not_cleared");
    expect(result.sourceStatus).toBe("pending");
  });

  it("rejects an unknown source status", async () => {
    const pipeline = new IngestionPipeline(embedder);
    const result = await pipeline.ingestDocument({
      title: "Unknown source",
      organization: "Test",
      content: "Content.",
      sourceStatus: "approved-ish",
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe("source_status_not_cleared");
  });
});
