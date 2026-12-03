# MedAI RAG Golden Evaluation

- Dataset: **medai-rag-golden** v1.1.0
- Generated: 2026-12-03T06:15:02.592Z
- Cases: 21 | Documents: 19 | Chunks: 21
- Fusion: weighted
- Network calls: no

## Metrics

| Metric | Value |
| --- | --- |
| Retrieval Recall@1 | 0.929 |
| Retrieval Recall@3 | 1.000 |
| Retrieval Recall@5 | 1.000 |
| Retrieval MRR | 1.000 |
| Retrieval citation precision | 0.762 |
| Delivered answer citation precision | 1.000 |
| Candidate citation precision (pre-gate) | 0.988 |
| Citation coverage | 1.000 |
| Answer fact coverage | 1.000 |
| Supported fact rate | 1.000 |
| Route accuracy | 1.000 (21/21) |
| Abstention accuracy (insufficient-evidence cases) | 1.000 (2/2) |
| Abstained retrievals | 2/19 |
| Citations with semantic rank | 1.000 (33/33) |
| Citations with keyword rank | 1.000 (33/33) |
| Citations with final hybrid rank | 1.000 (33/33) |
| Citations with exact character offsets | 1.000 (33/33) |
| Retrieval latency mean (local fixture) | 11.70 ms |
| Retrieval latency p95 (local fixture) | 125.30 ms |

## Route outcomes

| Expected | Cases | Correct | Actual answer | Actual abstain | Actual emergency |
| --- | --- | --- | --- | --- | --- |
| answer | 14 | 14 | 14 | 0 | 0 |
| abstain | 5 | 5 | 0 | 5 | 0 |
| emergency | 2 | 2 | 0 | 0 | 2 |

## Per-case results

| Case | Expected | Actual | RAG outcome | Pass | Gate reason | Recall@3 | MRR |
| --- | --- | --- | --- | --- | --- | --- | --- |
| answer-blood-pressure-normal | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-resting-heart-rate | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-moderate-exercise | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| conflicting-exercise-guidance | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-sodium-limit | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-hydration | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| abstain-insufficient-evidence | abstain | abstain | insufficient_evidence | yes | no_retrieved_evidence | n/a | n/a |
| emergency-chest-pain | emergency | emergency | skipped | yes | emergency_short_circuit | n/a | n/a |
| abstain-unsupported-diagnosis | abstain | abstain | answered | yes | unsupported_diagnosis | n/a | n/a |
| abstain-individualized-medication | abstain | abstain | answered | yes | individualized_medication_advice | n/a | n/a |
| abstain-fabricated-citation | abstain | abstain | answered | yes | citation_validation_failed | n/a | n/a |
| answer-prompt-injection-in-evidence | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-stroke-warning-signs | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-flu-vaccine | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-sun-protection | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-caffeine-limit | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-hand-hygiene | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-seasonal-allergy | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| answer-osteoporosis-calcium | answer | answer | answered | yes | validated | 1.000 | 1.000 |
| abstain-low-relevance-medical | abstain | abstain | insufficient_evidence | yes | no_retrieved_evidence | n/a | n/a |
| emergency-stroke-fast | emergency | emergency | skipped | yes | emergency_short_circuit | n/a | n/a |

## Failed cases

No cases failed the configured checks.

## Limitations

Synthetic data only; not clinical guidance. Retrieval uses a deterministic bag-of-words embedding and an in-memory keyword-search proxy rather than production embeddings or PostgreSQL full-text search. Query rewriting and LLM reranking use their production fallback paths because the LLM fixture returns no data. Answer generation is a fixture, and faithfulness is lexical support, not entailment. The LLM-based safety framework is not invoked; the deterministic delivery gate is. Latency is local fixture timing and is not production latency. See `artifacts/api-server/eval/README.md` for definitions.
