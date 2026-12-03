import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression tests for pgvector query construction.
 *
 * A vector literal is not valid SQL on its own: `<=> [0.1,0.2]::vector` is a
 * syntax error. The embedding must be sent as a bound parameter
 * (`<=> $1::vector`). When it was inlined with `sql.raw`, every semantic query
 * failed and PgVectorStore swallowed the error, so retrieval silently degraded
 * to keyword-only.
 */

const captured = vi.hoisted(() => ({ queries: [] as any[] }));

vi.mock("@workspace/db", async () => {
  const { defineTable } = await import("../helpers/fakeDb");
  return {
    db: {
      execute: async (query: any) => {
        captured.queries.push(query);
        return {
          rows: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              content: "resting heart rate",
              score: 0.91,
            },
          ],
        };
      },
    },
    documentChunksTable: defineTable("documentChunks", ["id", "documentId"]),
    medicalDocumentsTable: defineTable("medicalDocuments", ["id"]),
    knowledgeSourcesTable: defineTable("knowledgeSources", ["id"]),
  };
});

vi.mock("drizzle-orm", async () => await import("../helpers/drizzleMock"));

import { PgVectorStore } from "../../src/lib/rag/vector-store/pgVectorStore";

function embedding(): number[] {
  return Array.from({ length: 1536 }, (_, i) => i / 1536);
}

/** Flatten every SQL fragment, including nested `sql` predicates. */
function collectSqlText(node: any, output: string[] = []): string[] {
  if (node === null || node === undefined) return output;
  if (typeof node !== "object") return output;
  if (Array.isArray(node.strings)) output.push(...node.strings);
  if (Array.isArray(node.chunks)) {
    for (const chunk of node.chunks) collectSqlText(chunk, output);
  }
  if (Array.isArray(node.values)) {
    for (const value of node.values) collectSqlText(value, output);
  }
  if (typeof node.value === "string") output.push(node.value);
  return output;
}

describe("PgVectorStore.search", () => {
  beforeEach(() => {
    captured.queries.length = 0;
  });

  it("binds the query vector as a parameter instead of inlining it", async () => {
    const store = new PgVectorStore();
    await store.search({ embedding: embedding(), topK: 3 });

    const query = captured.queries.at(-1);
    expect(query.op).toBe("sql");

    // The vector text must be a bound value...
    expect(
      query.values.some(
        (value: unknown) =>
          typeof value === "string" && value.startsWith("[") && value.includes(","),
      ),
    ).toBe(true);

    // ...and never spliced into the SQL text, which yields `<=> [..]::vector`.
    expect(query.strings.join("")).not.toMatch(/<=>\s*\[/);
    expect(query.values.some((value: any) => value?.op === "raw")).toBe(false);
  });

  it("returns mapped results with their similarity score", async () => {
    const store = new PgVectorStore();
    const results = await store.search({ embedding: embedding(), topK: 3 });

    expect(store.lastError).toBeNull();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      chunkId: "chunk-1",
      documentId: "doc-1",
      score: 0.91,
    });
  });

  it("excludes documents marked pending from semantic retrieval", async () => {
    const store = new PgVectorStore();
    await store.search({ embedding: embedding(), topK: 3 });

    const query = captured.queries.at(-1);
    const sqlText = collectSqlText(query).join("");
    expect(sqlText).toContain("NOT EXISTS");
    expect(sqlText).toContain("md.source_status = 'pending'");
  });
});
