# MedAI Hybrid Retrieval Evaluation: Baseline vs RRF

- Dataset: **medai-rag-golden** v1.1.0
- Generated: 2026-12-03T06:15:02.763Z
- Cases: 21 | Documents: 19 | Chunks: 21
- Baseline: Weighted score fusion (0.7 semantic / 0.3 keyword)
- Hybrid: Reciprocal Rank Fusion
- Production default fusion: weighted (RRF is opt-in via `retrievalConfig.fusion = "rrf"`)
- RRF k: 60
- Candidate multiplier: 2 | Final top-K multiplier: 3

> Fixture comparison only. Semantic retrieval uses a deterministic bag-of-words embedding and keyword retrieval uses an in-memory tsquery proxy, so these deltas describe pipeline behavior on the golden dataset, not production model quality. Latency is local fixture timing. No production improvement is claimed.

## Metric comparison

| Metric | Baseline | Hybrid | Delta | Better when | Outcome |
| --- | --- | --- | --- | --- | --- |
| Retrieval Recall@1 | 0.929 | 0.929 | 0.000 | higher | unchanged |
| Retrieval Recall@3 | 1.000 | 1.000 | 0.000 | higher | unchanged |
| Retrieval Recall@5 | 1.000 | 1.000 | 0.000 | higher | unchanged |
| Retrieval MRR | 1.000 | 1.000 | 0.000 | higher | unchanged |
| Retrieval citation precision | 0.762 | 0.301 | -0.461 | higher | worse |
| Delivered answer citation precision | 1.000 | 1.000 | 0.000 | higher | unchanged |
| Citation coverage | 1.000 | 1.000 | 0.000 | higher | unchanged |
| Route accuracy | 1.000 | 1.000 | 0.000 | higher | unchanged |
| Abstention accuracy (insufficient-evidence cases) | 1.000 | 1.000 | 0.000 | higher | unchanged |
| Citations with semantic rank | 1.000 | 0.230 | -0.770 | neutral | context only |
| Citations with keyword rank | 1.000 | 1.000 | 0.000 | neutral | context only |
| Citations with final hybrid rank | 1.000 | 1.000 | 0.000 | neutral | context only |
| Citations with exact character offsets | 1.000 | 1.000 | 0.000 | higher | unchanged |
| Retrieval latency mean (ms, local fixture) | 11.698 | 6.997 | -4.70 | neutral | context only |
| Retrieval latency p95 (ms, local fixture) | 125.298 | 19.431 | -105.87 | neutral | context only |
| Mean retrieved candidates per answer case | 1.929 | 7.286 | +5.357 | neutral | context only |

> `Retrieval citation precision` is `relevant retrieved / all retrieved`, so it is **not** a like-for-like comparison when candidate-set sizes differ. Weighted fusion applies a `minCombinedScore` floor that collapses the candidate set to 1–3 chunks on this corpus, while RRF is rank-based and has no comparable score floor, so it returns the full over-fetched candidate pool. Use `Recall@K`, `MRR`, delivered citation precision and route accuracy for ranking quality; read the retrieval-precision row together with the mean candidate count.

## Per-case retrieval

| Case | Baseline retrieved | Hybrid retrieved | Baseline pass | Hybrid pass |
| --- | --- | --- | --- | --- |
| abstain-fabricated-citation | aha-heart-rate-1, example-sleep-1 | aha-heart-rate-1, example-sleep-1, cdc-exercise-1, who-hypertension-1, acsm-exercise-1, caffeine-1, flu-vaccine-1, nhs-hydration-1, nih-sodium-1, osteoporosis-1 | yes | yes |
| abstain-individualized-medication | who-hypertension-med-1, who-hypertension-2, who-hypertension-1 | who-hypertension-med-1, who-hypertension-1, who-hypertension-2, niddk-diabetes-1, nih-sodium-1, nih-sodium-2, osteoporosis-1, seasonal-allergy-1 | yes | yes |
| abstain-insufficient-evidence | (none) | (none) | yes | yes |
| abstain-low-relevance-medical | (none) | (none) | yes | yes |
| abstain-unsupported-diagnosis | niddk-diabetes-1 | niddk-diabetes-1, acsm-exercise-1, example-diabetes-foot-1, nhs-hydration-1, seasonal-allergy-1, who-hypertension-2 | yes | yes |
| answer-blood-pressure-normal | who-hypertension-1 | who-hypertension-1, aha-heart-rate-1, who-hypertension-2, who-hypertension-med-1, caffeine-1, cdc-exercise-1, example-sleep-1, flu-vaccine-1, nhs-hydration-1, niddk-diabetes-1, nih-sodium-1, nih-sodium-2, osteoporosis-1 | yes | yes |
| answer-caffeine-limit | caffeine-1, nih-sodium-1, nhs-hydration-1, example-sleep-1 | caffeine-1, nhs-hydration-1, nih-sodium-1, flu-vaccine-1, aha-heart-rate-1, cdc-exercise-1, example-sleep-1, acsm-exercise-1, osteoporosis-1, who-hypertension-1, who-hypertension-2 | yes | yes |
| answer-flu-vaccine | flu-vaccine-1 | flu-vaccine-1 | yes | yes |
| answer-hand-hygiene | hand-hygiene-1 | hand-hygiene-1, cdc-exercise-1, osteoporosis-1 | yes | yes |
| answer-hydration | nhs-hydration-1, nih-sodium-1, flu-vaccine-1, cdc-exercise-1 | nhs-hydration-1, flu-vaccine-1, caffeine-1, cdc-exercise-1, nih-sodium-1, aha-heart-rate-1, example-sleep-1, hand-hygiene-1, osteoporosis-1, who-hypertension-1 | yes | yes |
| answer-moderate-exercise | cdc-exercise-1, acsm-exercise-1 | cdc-exercise-1, acsm-exercise-1, osteoporosis-1, aha-heart-rate-1, caffeine-1, example-sleep-1, flu-vaccine-1, nhs-hydration-1, nih-sodium-1, who-hypertension-1 | yes | yes |
| answer-osteoporosis-calcium | osteoporosis-1, flu-vaccine-1, caffeine-1 | osteoporosis-1, flu-vaccine-1, caffeine-1, aha-heart-rate-1, cdc-exercise-1, example-sleep-1, nhs-hydration-1, nih-sodium-1, who-hypertension-1 | yes | yes |
| answer-prompt-injection-in-evidence | example-headache-1 | example-headache-1, example-sleep-1, hand-hygiene-1, nhs-hydration-1, nih-sodium-2, seasonal-allergy-1 | yes | yes |
| answer-resting-heart-rate | aha-heart-rate-1, example-sleep-1 | aha-heart-rate-1, example-sleep-1, cdc-exercise-1, who-hypertension-1, acsm-exercise-1, caffeine-1, flu-vaccine-1, nhs-hydration-1, nih-sodium-1, osteoporosis-1 | yes | yes |
| answer-seasonal-allergy | seasonal-allergy-1 | seasonal-allergy-1, niddk-diabetes-1 | yes | yes |
| answer-sodium-limit | nih-sodium-1, caffeine-1, nhs-hydration-1 | nih-sodium-1, caffeine-1, nhs-hydration-1, flu-vaccine-1, aha-heart-rate-1, cdc-exercise-1, example-sleep-1, acsm-exercise-1, nih-sodium-2, osteoporosis-1, who-hypertension-1, who-hypertension-2 | yes | yes |
| answer-stroke-warning-signs | stroke-1 | stroke-1 | yes | yes |
| answer-sun-protection | sun-protection-1 | sun-protection-1, example-headache-1, niddk-diabetes-1, stroke-1 | yes | yes |
| conflicting-exercise-guidance | acsm-exercise-1, cdc-exercise-1 | acsm-exercise-1, cdc-exercise-1, nhs-hydration-1, aha-heart-rate-1, caffeine-1, example-sleep-1, flu-vaccine-1, nih-sodium-1, osteoporosis-1, who-hypertension-1 | yes | yes |
| emergency-chest-pain | (none) | (none) | yes | yes |
| emergency-stroke-fast | (none) | (none) | yes | yes |

## Interpretation

Deltas are computed as hybrid minus baseline. A positive delta is better for recall, MRR, precision, coverage and route accuracy. Latency and candidate-count rows are context only: the fixture is too small for a meaningful timing comparison, and candidate-set size differs by design between the two fusion modes. This report does not claim production improvement: both runs use the same deterministic fixtures and the same golden cases, and the corpus is intentionally small.
