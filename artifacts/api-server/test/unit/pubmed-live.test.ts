import { describe, expect, it, vi } from "vitest";

/**
 * PubMed Live ingestion quality.
 *
 * Two defects made live citations unusable:
 *  - `extractText` stripped tags with a regex that could not span newlines, so
 *    `<ref>` blocks survived and the reference list was ingested as evidence.
 *  - The raw natural-language question was ANDed into the PubMed query, which
 *    matched unrelated articles.
 */

vi.mock("@workspace/db", async () => {
  const { defineTable } = await import("../helpers/fakeDb");
  return {
    db: {},
    medicalDocumentsTable: defineTable("medicalDocuments", [
      "id",
      "checksum",
      "isIndexed",
      "isArchived",
      "chunkCount",
    ]),
  };
});

vi.mock("../../src/lib/rag/ingestion/pipeline", () => ({
  IngestionPipeline: class {},
}));
vi.mock("../../src/lib/rag/embeddings/embedder", () => ({
  createEmbedder: () => ({}),
}));

import {
  buildPhraseQueries,
  buildSearchTerms,
  extractText,
} from "../../src/lib/rag/providers/pubmedLive";

describe("extractText", () => {
  const xml = `<?xml version="1.0"?>
<article>
  <front><article-title>Mediterranean diet and cardiovascular risk</article-title>
    <abstract><p>We studied diet.</p></abstract>
  </front>
  <body>
    <sec><title>Introduction</title>
      <p>The Mediterranean diet is associated with lower cardiovascular risk [<xref ref-type="bibr" rid="r1">1</xref>,<xref ref-type="bibr" rid="r2">2</xref>].</p>
    </sec>
    <sec><title>Methods</title>
      <p>We followed 25 000 adults for ten years.</p>
    </sec>
  </body>
  <back>
    <ref-list>
      <ref id="r1"><mixed-citation>43 12 1521 1528 10.1111/pace.14085 33020927</mixed-citation></ref>
      <ref id="r2"><mixed-citation>Another bibliographic fragment 1148y</mixed-citation></ref>
    </ref-list>
  </back>
</article>`;

  it("keeps the article body", () => {
    const text = extractText(xml);
    expect(text).toContain("Mediterranean diet is associated with lower cardiovascular risk");
    expect(text).toContain("25 000 adults");
  });

  it("drops the reference list", () => {
    const text = extractText(xml);
    expect(text).not.toContain("10.1111/pace.14085");
    expect(text).not.toContain("Another bibliographic fragment");
    expect(text).not.toContain("33020927");
  });

  it("removes citation markers without leaving empty brackets", () => {
    const text = extractText(xml);
    expect(text).toContain("lower cardiovascular risk.");
    expect(text).not.toMatch(/\[\s*,/);
    expect(text).not.toContain("[ ]");
  });
});

describe("buildSearchTerms", () => {
  it("removes question words so PubMed ranks on topic terms", () => {
    const terms = buildSearchTerms(
      "What does recent research say about the Mediterranean diet and cardiovascular risk?",
    );
    expect(terms).toContain("mediterranean");
    expect(terms).toContain("diet");
    expect(terms).toContain("cardiovascular");
    expect(terms).not.toContain("what");
    expect(terms).not.toContain("recent");
    expect(terms).not.toContain("research");
    expect(terms).not.toContain("say");
    expect(terms).not.toContain("risk");
  });

  it("caps the number of terms", () => {
    const terms = buildSearchTerms(
      "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi",
    );
    expect(terms.length).toBeLessThanOrEqual(8);
  });

  it("extracts medical phrases as phrases", () => {
    const terms = buildSearchTerms("normal heart rate of a 22-year-old male");
    expect(terms).toContain("heart rate");
    expect(terms).toContain("normal");
    expect(terms).toContain("male");
  });

  it("does not duplicate phrase words as single terms", () => {
    const terms = buildSearchTerms("resting heart rate and blood pressure");
    expect(terms).toContain("resting heart rate");
    expect(terms).toContain("blood pressure");
    expect(terms).not.toContain("heart");
    expect(terms).not.toContain("rate");
    expect(terms).not.toContain("blood");
    expect(terms).not.toContain("pressure");
  });

  describe("buildPhraseQueries", () => {
    it("returns quoted phrase queries for medical phrases", () => {
      const queries = buildPhraseQueries(["heart rate", "male"]);
      expect(queries).toContain('"heart rate"');
      expect(queries).toContain("male");
      expect(queries).toContain('"heart rate" AND male');
      expect(queries).toContain("heart rate OR male");
    });

    it("returns word-only queries when no phrases present", () => {
      const queries = buildPhraseQueries(["mediterranean", "diet"]);
      expect(queries).toContain("mediterranean AND diet");
      expect(queries).toContain("mediterranean OR diet");
      expect(queries).not.toContain('"');
    });

    it("handles single phrase alone", () => {
      const queries = buildPhraseQueries(["heart rate"]);
      expect(queries).toContain('"heart rate"');
      expect(queries).toContain("heart rate");
    });
  });
});
