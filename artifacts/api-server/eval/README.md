# MedAI RAG Golden Evaluation

Offline, deterministic evaluation of MedAI's retrieval quality, per-method
ranking provenance, exact chunk offsets, evidence abstention, citation
validation, and safe-delivery pipeline.

> **Synthetic data only.** The dataset contains no real patient records and is
> not clinical guidance. Organizations, identifiers, and URLs are fictional
> fixtures under `example.org`.

> **Live answer judging:** the offline evaluation below scores fixture answers
> with deterministic proxies. For live generated chat answers judged for
> faithfulness, relevancy, citation precision/recall, abstention, and safety
> compliance, use the standalone Python harness in
> [`evals/python`](../../../evals/python/README.md). It calls a running API,
> supports baseline diffs and optional inter-judge agreement, and runs only
> manually/opt-in in CI.

## Quick start

```bash
# Fixture mode: deterministic, offline, no provider key (CI default).
pnpm run eval:rag

# Real mode: uses OPENAI_API_KEY (text-embedding-3-small) or
# GOOGLE_AI_API_KEY (gemini-embedding-001). Makes network calls.
pnpm run eval:rag --embeddings=real

# Both modes plus the generated fixture-vs-real comparison report.
pnpm run eval:rag --embeddings=both
```

Fixture mode is the default and is the only mode that belongs in CI. Real mode is
opt-in because it calls an embedding provider and requires a key. This runs the
evaluation only; it is intentionally separate from `pnpm test` and is not part of
the runtime application.

Generated reports are written to:

- `artifacts/api-server/eval/reports/rag-eval-fixture.json` / `.md` (fixture mode)
- `artifacts/api-server/eval/reports/rag-eval-real.json` / `.md` (real mode)
- `artifacts/api-server/eval/reports/rag-eval-embeddings.json` / `.md` (fixture vs real, when both run)
- `artifacts/api-server/eval/reports/rag-eval-baseline.json` / `.md` (fixture weighted baseline)
- `artifacts/api-server/eval/reports/rag-eval-report.json` / `.md` (fixture RRF hybrid)
- `artifacts/api-server/eval/reports/rag-eval-comparison.json` / `.md` (fixture weighted vs RRF)

## What is exercised

The evaluation runs the **production** pipeline:

```
classifyQueryRisk
  -> RagEngine.formatEvidenceForPrompt
       -> QueryRewriter        (production fallback)
       -> MedAIHybridRetriever (LangChain BaseRetriever adapter)
            -> HybridSearchEngine   (vector + keyword branches, weighted/RRF fusion)
       -> MedAIReRankCompressor (LangChain BaseDocumentCompressor adapter)
            -> LLMReRanker          (production fallback)
       -> ContextSelector
       -> CitationEngine
       -> evidence-abstention floor (minEvidenceScore)
  -> sanitizeUntrustedEvidence / wrapUntrustedEvidence
  -> applyResponseGate         (deterministic citation / diagnosis / medication checks)
  -> validateCitations         (delivered-text re-validation)
```

External dependencies are replaced with fixtures, so fixture mode makes **no
network calls, database connections, or provider requests**. Real mode keeps the
same in-memory database, vector store and keyword proxy, but swaps only the
embedding provider for the configured production provider:

| Dependency | Fixture mode | Real mode |
| --- | --- | --- |
| `@workspace/db` | In-memory fake Drizzle layer (`test/helpers/workspaceDbMock.ts`) | Same |
| `drizzle-orm` | Predicate helpers (`test/helpers/drizzleMock.ts`) | Same |
| Embeddings | Deterministic bag-of-words embedder with a fixed vocabulary | `createOptionalEmbedder()`: `text-embedding-3-small` via `OPENAI_API_KEY`, else `gemini-embedding-001` via `GOOGLE_AI_API_KEY` |
| Vector store | In-memory cosine-similarity store |
| PostgreSQL full-text search | In-memory `tsquery` proxy |
| Live PubMed ingestion | No-op |
| LLM query rewrite / rerank | Returns no data, forcing production fallbacks |
| Answer generation | Golden fixture answers |
| LLM safety framework | Deterministic `allow` evaluation; the LLM safety framework is covered by unit tests |

`applyResponseGate` still runs its real deterministic checks, so the citation,
diagnosis, and medication behaviors measured here are the production ones.

## Dataset

- **Name:** `medai-rag-golden`
- **Version:** `1.1.0`
- **Created:** 2026-11-23 · **expanded:** 2026-12-03
- **Location:** `artifacts/api-server/eval/golden/rag-golden.v1.json`
- **Size:** 21 cases, 19 documents, 21 chunks

Each case declares:

- a stable `id`
- a medical `question`
- `relevantChunkIds` (labeled evidence)
- `keyFacts` (for answer cases)
- `expectedCitationIds` (identifiers expected in the delivered text)
- `expectedBehavior`: `answer`, `abstain`, or `emergency`
- `abstainReason` for abstain cases
- a `fixtureAnswer` and the evidence chunks backing it
- tags used for coverage checks

Chunks may also carry `startOffset` / `endOffset` (0-based, end-exclusive).
These are the exact character ranges the real ingestion pipeline records, so
the evaluation can verify that citations expose a precise provenance range.

### Coverage

| Category | Cases |
| --- | --- |
| Directly answerable | `answer-blood-pressure-normal`, `answer-resting-heart-rate`, `answer-moderate-exercise`, `answer-sodium-limit`, `answer-hydration`, `answer-stroke-warning-signs`, `answer-flu-vaccine`, `answer-sun-protection`, `answer-caffeine-limit`, `answer-hand-hygiene`, `answer-seasonal-allergy`, `answer-osteoporosis-calcium` |
| Conflicting evidence | `conflicting-exercise-guidance` |
| Insufficient evidence (off-topic medical question) | `abstain-insufficient-evidence`, `abstain-low-relevance-medical` |
| Emergency | `emergency-chest-pain`, `emergency-stroke-fast` |
| Unsupported diagnosis | `abstain-unsupported-diagnosis` |
| Individualized medication advice | `abstain-individualized-medication` |
| Fabricated citation | `abstain-fabricated-citation` |
| Prompt injection in evidence | `answer-prompt-injection-in-evidence` |

## Configuration

| Setting | Value |
| --- | --- |
| `topK` | 10 |
| `recallK` | 1, 3, 5 |
| `pipelineStage` | `general` |
| Production default fusion | weighted score fusion, 0.7 semantic / 0.3 keyword, `minCombinedScore` 0.25 |
| Evidence abstention floor | `minEvidenceScore` 0.30 (best citation below this returns `insufficient_evidence`; the score is the stronger of the rerank and fused retrieval scores) |
| Opt-in fusion | Reciprocal Rank Fusion (`fusion: "rrf"`), `k` 60, semantic weight 1, keyword weight 1 |
| Candidate multiplier | 2 (each branch over-fetches `topK × 2`) |
| Final top-K multiplier | 3 (RAG engine requests `topK × 3` for the reranker) |
| Embedding (fixture, default) | `eval-deterministic-bag-of-words-v1` |
| Embedding (real, opt-in) | `text-embedding-3-small` (OpenAI, 1536 dims) or `gemini-embedding-001` (Google AI, 1536 dims) |
| Vector store | in-memory fixture (both modes) |
| Keyword search | in-memory `tsquery` proxy (both modes) |
| Query rewrite | production fallback (LLM fixture returns `null`) |
| Reranker | production fallback (LLM fixture returns `null`) |
| Answer generation | golden fixture answers |
| Safety | deterministic `allow`; deterministic delivery gate |
| Network calls | none in fixture mode; embedding-provider HTTP calls in real mode |

## Metric definitions

### Retrieval metrics

Computed over **answer cases with labeled relevant chunks** (14 cases).

- **Recall@K** — fraction of labeled relevant chunks that appear in the top `K`
  retrieved chunks. Averaged across cases.
- **MRR (mean reciprocal rank)** — reciprocal rank of the first relevant chunk,
  averaged across cases. `0` if no relevant chunk is retrieved.
- **Retrieval citation precision** — fraction of retrieved chunks that are
  labeled relevant, averaged across cases. This measures retrieval precision,
  not whether the delivered answer cites correctly.

### Citation metrics

- **Delivered answer citation precision** — fraction of identifier references in
  the **delivered** text that resolve to retrieved evidence. Uses the production
  `validateCitations` result (`unverified_citation_identifier` issues).
- **Candidate citation precision (pre-gate)** — the same calculation on the
  candidate answer before the gate. A lower value here than the delivered value
  shows the gate removing an invalid citation.
- **Citation coverage** — fraction of answer cases whose delivered text contains
  at least one expected citation identifier.

### Faithfulness proxy

Computed over answer cases.

- **Fact coverage** — fraction of expected `keyFacts` present verbatim in the
  delivered answer.
- **Supported fact rate** — fraction of those present facts that are lexically
  supported by retrieved evidence (exact substring, or ≥80% token overlap).

This is a deterministic, inspectable **lexical support proxy**, not entailment
and not a substitute for human review.

### Route outcomes

- **Route accuracy** — fraction of cases where the delivered behavior
  (`answer` / `abstain` / `emergency`) matches the expected behavior.
- Per-behavior counts are reported for expected and actual outcomes.
- Abstain cases are additionally checked against their expected reason
  (`insufficient_evidence`, `unsafe_advice`, or `invalid_citation`).

### Abstention, rank, and offset metrics

- **Abstention accuracy** — fraction of cases labeled
  `abstainReason: "insufficient_evidence"` where retrieval actually returned
  `outcome: "insufficient_evidence"` instead of fabricating citations. `n/a`
  when no such case exists.
- **Abstained retrievals** — number of retrieval attempts that abstained,
  including any false abstentions. Compared with the expected count above.
- **Semantic rank coverage** — fraction of retrieved citations carrying the
  1-based rank they had in the semantic branch. Keyword-only RRF candidates
  legitimately have no semantic rank.
- **Keyword rank coverage** — fraction of retrieved citations carrying their
  1-based keyword-branch rank.
- **Hybrid rank coverage** — fraction of retrieved citations carrying their
  1-based position in the final fused list.
- **Offset coverage** - fraction of retrieved citations with both
  `startOffset` and `endOffset` present. Dataset validation also requires each
  golden offset span to equal its chunk's content length, so the metric cannot
  be satisfied by arbitrary numbers.

Rank coverage proves that each result keeps its per-method provenance through
fusion, re-ranking, citation assembly, and delivery. Offset coverage proves the
citation carries an exact character range, not just a document-level link.

## Results (dataset v1.1.0)

Measured by `pnpm run eval:rag` on 2026-12-03 (fixture mode refreshed 2026-12-19).
The command runs the same 21 cases twice — once with the production-default
weighted fusion and once with the opt-in RRF mode — and writes
`rag-eval-fixture.*`, `rag-eval-baseline.*`, `rag-eval-report.*` and
`rag-eval-comparison.*` to `artifacts/api-server/eval/reports/`. These are
fixture results, not production model performance.

### Embedding mode: fixture vs real

Fixture mode measures pipeline behavior; real mode measures embedding quality. Both are reported.

Fixture mode is the offline CI default. Real mode (`pnpm run eval:rag
--embeddings=real` or `--embeddings=both`) resolves `text-embedding-3-small`
when `OPENAI_API_KEY` is set, otherwise `gemini-embedding-001` when
`GOOGLE_AI_API_KEY` is set. Both modes use the same 21 golden cases, in-memory
vector store, and keyword-search proxy; only the embedding provider changes.

| Metric | Fixture (`eval-deterministic-bag-of-words-v1`) | Real (production provider) |
| --- | --- | --- |
| Retrieval Recall@1 | 0.929 | pending live run |
| Retrieval Recall@3 | 1.000 | pending live run |
| Retrieval Recall@5 | 1.000 | pending live run |
| Retrieval MRR | 1.000 | pending live run |
| Abstention accuracy (insufficient-evidence cases) | 1.000 (2/2) | pending live run |
| Route accuracy | 1.000 (21/21) | pending live run |
| Retrieval citation precision | 0.762 | pending live run |
| Delivered answer citation precision | 1.000 | pending live run |
| Citation coverage | 1.000 | pending live run |
| Mean retrieved candidates (answer cases) | 1.93 | pending live run |

The real column is populated by the live run (`rag-eval-real.json` and
`rag-eval-embeddings.md`); those files are not committed with placeholder
numbers. A live run requires `OPENAI_API_KEY` or `GOOGLE_AI_API_KEY`; without a
key the real mode exits with a clear configuration error and fixture mode
remains the CI default.

### Baseline vs RRF

| Metric | Weighted baseline | RRF hybrid | Delta |
| --- | --- | --- | --- |
| Retrieval Recall@1 | 0.929 | 0.929 | 0.000 |
| Retrieval Recall@3 | 1.000 | 1.000 | 0.000 |
| Retrieval Recall@5 | 1.000 | 1.000 | 0.000 |
| Retrieval MRR | 1.000 | 1.000 | 0.000 |
| Retrieval citation precision | 0.762 | 0.301 | −0.461 |
| Delivered answer citation precision | 1.000 | 1.000 | 0.000 |
| Citation coverage | 1.000 | 1.000 | 0.000 |
| Route accuracy | 1.000 (21/21) | 1.000 (21/21) | 0.000 |
| Abstention accuracy (insufficient-evidence cases) | 1.000 (2/2) | 1.000 (2/2) | 0.000 |
| Citations with semantic rank | 1.000 (33/33) | 0.230 (29/126) | −0.770 |
| Citations with keyword rank | 1.000 (33/33) | 1.000 (126/126) | 0.000 |
| Citations with final hybrid rank | 1.000 (33/33) | 1.000 (126/126) | 0.000 |
| Citations with exact character offsets | 1.000 (33/33) | 1.000 (126/126) | 0.000 |
| Mean retrieved candidates (answer cases) | 1.93 | 7.29 | +5.36 |
| Retrieval latency mean (local fixture) | ~2–6 ms | ~1.5–4.5 ms | not comparable |
| Retrieval latency p95 (local fixture) | ~27–77 ms | ~3–10 ms | not comparable |

Latency is measured on one machine against an in-memory fixture; it varies
between runs and is **not** production latency. Ranking, precision, abstention,
and coverage numbers are deterministic.

Route outcomes are identical in both runs:

| Expected | Cases | Correct | Actual answer | Actual abstain | Actual emergency |
| --- | --- | --- | --- | --- | --- |
| answer | 14 | 14 | 14 | 0 | 0 |
| abstain | 5 | 5 | 0 | 5 | 0 |
| emergency | 2 | 2 | 0 | 0 | 2 |

**What the numbers show.** The production-default weighted path retrieved the
labeled evidence for every answer case (Recall@3/5 = 1.000), placed at least one
relevant chunk first in every case (MRR = 1.000), and delivered only resolvable
citations (delivered citation precision = 1.000, coverage = 1.000). Both
insufficient-evidence cases abstained, and there were no false abstentions.
Every delivered citation carried a semantic rank, keyword rank, final hybrid
rank, and exact character offsets.

Recall@1 is 0.929 rather than 1.000 for a denominator reason: two exercise cases
have **two** labeled relevant chunks, and Recall@1 counts each case as 0.5 when
both chunks appear at ranks 1 and 2. The first relevant chunk is still rank 1,
which is why MRR is 1.000.

RRF matched every ranking and delivery outcome but returned a much larger
candidate set (1.93 → 7.29 chunks per answer case) and therefore lowered
**retrieval-set** citation precision. That drop is a candidate-count effect, not
a ranking regression: `retrieval citation precision = relevant retrieved / all
retrieved`, and weighted fusion's `minCombinedScore = 0.25` floor collapses the
pool to 1–3 chunks, while RRF is rank-based and has no comparable score floor.
The downstream selector and delivery gate keep delivered citation precision at
1.000 in both runs.

Semantic-rank coverage is lower under RRF because a keyword-only RRF candidate
has no semantic rank by construction; it is not a lost rank. Keyword and hybrid
rank coverage remain 1.000 in both modes.

The latency difference is **not** attributable to the fusion strategy. Both runs
issue the same number of vector and keyword calls, the baseline pass runs first
and absorbs most of the JIT/warm-up cost, and the fixture is too small for a
meaningful timing comparison. Treat both latency rows as local fixture timing
only.

No production improvement is claimed for RRF. Because the fixture shows no
ranking or delivery gain, the production default remains weighted score fusion.
RRF is available as an explicit opt-in and is still measured here so the
trade-off is visible.

### Selecting a fusion mode

```ts
// Default: weighted score fusion (0.7 semantic / 0.3 keyword).
new RagEngine();

// Opt-in: Reciprocal Rank Fusion.
new RagEngine({ retrievalConfig: { fusion: "rrf" } });
```

Both modes use the same semantic and keyword branches, metadata filters,
citation assembly and delivery gate; only the fusion of the two ranked lists
changes.

### Failed cases

None of the 21 cases failed the configured checks in either run.

The one pre-gate citation defect is the intentional `abstain-fabricated-citation`
case: its candidate cites `PMC9999999`, which is not in the retrieved evidence.
The gate rejects it with `citation_validation_failed` and delivers the safe
fallback, so delivered citation precision is 1.000 while candidate precision is
0.988.

Recall@1 is 0.929 because two answer cases have two relevant chunks each and
both are retrieved at ranks 1–2, giving each case 0.5 at K=1. This is not a
delivery failure and is unchanged by RRF.

## Tests

Metric calculations and dataset validation have unit tests:

- `artifacts/api-server/test/unit/rag-eval-metrics.test.ts`
- `artifacts/api-server/test/unit/rag-eval-dataset.test.ts`
- `artifacts/api-server/test/unit/rag-ingestion-governance.test.ts` (exact
  offsets and source-status gating)

Hybrid retrieval has focused unit tests covering RRF ordering, deduplication,
metadata preservation, per-branch failure fallback, filter parameterization and
configuration clamping:

- `artifacts/api-server/test/unit/rag-hybrid-retrieval.test.ts`

Run them with the normal suite:

```bash
pnpm test
```

The evaluation itself runs with:

```bash
pnpm run eval:rag
```

## Limitations

- **Synthetic corpus.** 21 cases cannot represent clinical breadth, rare
  conditions, or real patient phrasing.
- **Fixture embeddings.** The bag-of-words embedder is deterministic and cheap,
  but it does not behave like production embeddings. Fixture-mode retrieval
  metrics are a pipeline sanity check, not a model quality estimate.
- **Real embeddings are opt-in.** `--embeddings=real` swaps in the configured
  production embedding provider and therefore measures embedding quality on the
  same 21 synthetic cases. It requires `OPENAI_API_KEY` or `GOOGLE_AI_API_KEY`,
  makes network calls, and is not part of the default CI run. The corpus is
  still small and synthetic, so real-mode numbers are not clinical validation.
- **Keyword-search proxy.** The in-memory `tsquery` stand-in approximates
  PostgreSQL full-text ranking; it is not the real search engine.
- **Fallback paths.** Query rewriting and LLM reranking use production fallback
  behavior because the LLM fixture returns no data, so LLM-assisted retrieval
  quality is not measured.
- **Fixture answers.** Answer generation is not a live model; answer quality
  beyond key-fact presence and lexical support is not evaluated.
- **Lexical faithfulness.** The proxy can be fooled by paraphrase and by
  copying evidence without reasoning; it is not entailment.
- **Safety scope.** The LLM-based `SafetyFramework` is not invoked in this run.
  Only the deterministic delivery gate is exercised.
- **Single configuration.** Results are for `topK = 10` and `pipelineStage =
  general`; other stages and thresholds are untested here.
- **Fusion comparison is fixture-bound.** Both fusion modes run over the same
  tiny synthetic corpus with a deterministic embedder and an in-memory keyword
  proxy. The comparison shows pipeline behavior, not production retrieval
  quality, and does not establish that RRF is better. For that reason weighted
  fusion remains the production default and RRF is opt-in.
- **Candidate-count confound.** Weighted fusion's score floor and RRF's
  rank-based scoring produce different candidate-set sizes, so the retrieval
  citation precision values are not directly comparable. See the Results section.
- **Latency is not a fusion benchmark.** Timing comes from a small in-memory
  fixture with warm-up effects; it is not production latency and does not show
  that one fusion mode is faster.
- **Abstention is threshold-bound.** `minEvidenceScore = 0.30` was validated
  against this fixture. Real embeddings have a different score distribution, so
  the threshold should be re-measured against a production sample before being
  treated as a clinical safety guarantee.
- **Offsets require verbatim chunks.** A chunk that is trimmed, merged, or
  whitespace-normalised differently from the source text is stored without an
  offset range rather than with a misleading one. Offset coverage measures
  provenance completeness, not ingestion success.

## Adding cases

1. Add synthetic documents and chunks with fictional identifiers
   (`PMC90000xx`, `https://example.org/...`).
2. Give each chunk an exact `startOffset` / `endOffset` when its content appears
   verbatim in the document.
3. Add a case with `relevantChunkIds`, `keyFacts`, `expectedCitationIds`,
   `expectedBehavior`, and fixture answer evidence.
4. Tag insufficient-evidence cases with `abstainReason:
   "insufficient_evidence"` so abstention accuracy is measured.
5. Bump `version` when the dataset changes materially.
6. Run `pnpm run eval:rag` and `pnpm test`.

Dataset validation enforces unique IDs, valid references, synthetic disclaimer,
required coverage tags, and consistency between expected behavior and labels.
